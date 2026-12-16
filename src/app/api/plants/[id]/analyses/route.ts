import { NextResponse } from 'next/server';
import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { ensureSeedData } from '@/lib/seed-data';
import { landAnalysisOnPlant } from '@/lib/analysis-landing';
import { getLogger } from '@/lib/logger';

const log = getLogger().child({ tag: '[PLANT-ANALYSES]' });

type Params = { params: Promise<{ id: string }> };

export async function GET(_: Request, { params }: Params) {
  const { id } = await params;
  await ensureSeedData();
  const analyses = await prisma.plantAnalysis.findMany({
    where: { plantId: id },
    orderBy: { createdAt: 'desc' },
    take: 20
  });

  return NextResponse.json({ success: true, data: analyses });
}

const MAX_DIAGNOSIS_CHARS = 8000;
const MAX_TEXT_CHARS = 2000;
const MAX_ISSUES = 50;
const MAX_LISTS = 25;

function cleanString(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  return trimmed.length > max ? trimmed.slice(0, max) : trimmed;
}

function cleanStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => cleanString(item, MAX_TEXT_CHARS))
    .filter((item): item is string => typeof item === 'string')
    .slice(0, MAX_LISTS);
}

function cleanIssues(value: unknown): unknown[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, MAX_ISSUES).map((item) => {
    if (typeof item === 'string') return item.length > MAX_TEXT_CHARS ? item.slice(0, MAX_TEXT_CHARS) : item;
    if (item && typeof item === 'object' && !Array.isArray(item)) {
      const record = item as Record<string, unknown>;
      return {
        type: cleanString(record.type, 80),
        name: cleanString(record.name, 120),
        severity: cleanString(record.severity, 20),
        description: cleanString(record.description, MAX_TEXT_CHARS),
        confidence:
          typeof record.confidence === 'number' && Number.isFinite(record.confidence)
            ? record.confidence
            : undefined
      };
    }
    return undefined;
  }).filter((item) => item !== undefined);
}

/**
 * POST /api/plants/[id]/analyses
 *
 * Record an analysis produced OUTSIDE CannaAI's LM Studio pipeline — e.g. a
 * Hermes-agent vision scan or another agent with its own model — on the plant
 * timeline. Same landing path as /api/analyze (PlantAnalysis archive row,
 * PlantHealthAnalytics, AnalysisHistory, Plant.health), tagged with
 * source 'hermes_agent_scan' so it is never confused with a local-LLM run.
 */
export async function POST(request: Request, { params }: Params) {
  const { id } = await params;
  await ensureSeedData();

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ success: false, error: 'Invalid JSON body' }, { status: 400 });
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return NextResponse.json({ success: false, error: 'Body must be a JSON object' }, { status: 400 });
  }
  const record = body as Record<string, unknown>;

  const diagnosis = cleanString(record.diagnosis, MAX_DIAGNOSIS_CHARS);
  const healthScore =
    typeof record.healthScore === 'number' && Number.isFinite(record.healthScore)
      ? Math.max(0, Math.min(100, record.healthScore))
      : undefined;
  if (!diagnosis && healthScore === undefined) {
    return NextResponse.json(
      { success: false, error: 'Provide at least a diagnosis or a healthScore (0-100)' },
      { status: 400 }
    );
  }

  const provider = cleanString(record.provider, 60) || 'hermes-agent';
  const urgency = cleanString(record.urgency, 20);
  const model = cleanString(record.model, 120);
  const scanId = cleanString(record.scanId, 120);
  const confidenceRaw =
    typeof record.confidence === 'number' && Number.isFinite(record.confidence)
      ? record.confidence
      : undefined;
  // Accept confidence on either scale (0-1 or 0-100); landAnalysisOnPlant wants 0-1.
  const confidence =
    confidenceRaw === undefined
      ? undefined
      : confidenceRaw > 1
        ? Math.min(1, confidenceRaw / 100)
        : Math.max(0, confidenceRaw);
  const issues = cleanIssues(record.issues);
  const recommendations = cleanStringArray(record.recommendations);

  let plant: { id: string } | null;
  try {
    plant = await prisma.plant.findUnique({ where: { id }, select: { id: true } });
  } catch (error) {
    log.error('plant_analyses.lookup_failed', { plantId: id, error: error instanceof Error ? error.message : String(error) });
    return NextResponse.json({ success: false, error: 'Failed to record analysis' }, { status: 500 });
  }
  if (!plant) {
    return NextResponse.json({ success: false, error: 'Plant not found' }, { status: 404 });
  }

  const analysisResult = {
    source: 'hermes_agent_scan',
    diagnosis: diagnosis ?? '',
    healthScore,
    urgency,
    confidence: confidence === undefined ? undefined : confidence * 100,
    detectedIssues: issues,
    recommendations,
    provider,
    model,
    scanId
  };
  const imageInfo =
    record.imageInfo && typeof record.imageInfo === 'object' && !Array.isArray(record.imageInfo)
      ? (record.imageInfo as Record<string, unknown>)
      : undefined;

  let analysis: { id: string };
  try {
    analysis = await prisma.plantAnalysis.create({
      data: {
        plantId: id,
        request: { source: 'hermes_agent_scan', provider, model, scanId },
        result: analysisResult as Prisma.InputJsonValue,
        provider,
        imageInfo: imageInfo as Prisma.InputJsonValue | undefined
      }
    });
  } catch (error) {
    log.error('plant_analyses.create_failed', { plantId: id, error: error instanceof Error ? error.message : String(error) });
    return NextResponse.json({ success: false, error: 'Failed to record analysis' }, { status: 500 });
  }

  // Land it on the plant-facing stores (guarded internally — never throws).
  await landAnalysisOnPlant({
    plantId: id,
    analysisId: analysis.id,
    analysisType: 'manual_comprehensive',
    source: 'hermes_agent_scan',
    provider,
    diagnosis,
    healthScore,
    confidence,
    urgency,
    issues,
    recommendations,
    historyData: {
      source: 'hermes_agent_scan',
      provider,
      model: model ?? null,
      scanId: scanId ?? null,
      score: healthScore ?? null,
      diagnosis: diagnosis ?? null,
      urgency: urgency ?? null,
      issueCount: issues.length
    }
  });

  return NextResponse.json({ success: true, data: analysis }, { status: 201 });
}
