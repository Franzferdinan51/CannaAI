import { NextResponse } from 'next/server';
import { generateDailyReport, aggregateData, cleanupOldData } from '@/lib/analytics-utils';
import { getLogger } from '@/lib/logger';

export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== 'object') {
      return NextResponse.json({ success: false, error: 'Request body must be JSON' }, { status: 400 });
    }
    const { task, date } = body;

    const parseDate = (value: unknown, label: string): Date | null => {
      if (value === undefined || value === null || value === '') return new Date();
      const parsed = new Date(value as string);
      if (Number.isNaN(parsed.getTime())) return null;
      void label;
      return parsed;
    };

    switch (task) {
      case 'generate-daily-report': {
        const reportDate = parseDate(date, 'date');
        if (!reportDate) {
          return NextResponse.json({ success: false, error: 'Invalid date' }, { status: 400 });
        }
        await generateDailyReport(reportDate);
        return NextResponse.json({
          success: true,
          message: `Generated daily report for ${reportDate.toISOString().split('T')[0]}`,
        });
      }

      case 'cleanup-data': {
        const rawDays = body.retentionDays ?? 90;
        const retentionDays = Number(rawDays);
        if (!Number.isInteger(retentionDays) || retentionDays < 1 || retentionDays > 3650) {
          return NextResponse.json(
            { success: false, error: 'retentionDays must be an integer between 1 and 3650' },
            { status: 400 },
          );
        }
        await cleanupOldData(retentionDays);
        return NextResponse.json({
          success: true,
          message: `Cleaned up data older than ${retentionDays} days`,
        });
      }

      case 'aggregate-data': {
        const allowedPeriods = ['hourly', 'daily', 'weekly', 'monthly'];
        const aggPeriod = String(body.period || 'daily');
        if (!allowedPeriods.includes(aggPeriod)) {
          return NextResponse.json(
            { success: false, error: `period must be one of: ${allowedPeriods.join(', ')}` },
            { status: 400 },
          );
        }
        const startDate = parseDate(body.startDate, 'startDate');
        const endDate = parseDate(body.endDate, 'endDate');
        if (!startDate || !endDate) {
          return NextResponse.json({ success: false, error: 'Invalid startDate or endDate' }, { status: 400 });
        }
        if (startDate.getTime() > endDate.getTime()) {
          return NextResponse.json({ success: false, error: 'startDate must be before endDate' }, { status: 400 });
        }
        await aggregateData(aggPeriod as any, startDate, endDate);
        return NextResponse.json({
          success: true,
          message: `Aggregated ${aggPeriod} data from ${startDate.toISOString()} to ${endDate.toISOString()}`,
        });
      }

      case 'run-scheduled-tasks':
        // Generate daily report for yesterday
        await generateDailyReport(new Date(Date.now() - 24 * 60 * 60 * 1000));

        // Aggregate hourly data
        const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000);
        await aggregateData('hourly', oneHourAgo, new Date());

        // Cleanup old data monthly
        const today = new Date();
        if (today.getDate() === 1) {
          await cleanupOldData(90);
        }

        return NextResponse.json({
          success: true,
          message: 'Scheduled tasks completed successfully',
        });

      default:
        return NextResponse.json(
          {
            success: false,
            error: 'Unknown task. Available tasks: generate-daily-report, cleanup-data, aggregate-data, run-scheduled-tasks',
          },
          { status: 400 }
        );
    }
  } catch (error) {
    getLogger().error('scheduled_task_execute_failed', { error: error instanceof Error ? error.message : 'unknown' });
    return NextResponse.json(
      {
        success: false,
        error: 'Failed to execute task',
        message: error instanceof Error ? error.message : 'Unknown error',
      },
      { status: 500 }
    );
  }
}

export async function GET(request: Request) {
  try {
    // Health check endpoint
    return NextResponse.json({
      success: true,
      message: 'Scheduled Tasks API is running',
      availableTasks: [
        'generate-daily-report',
        'cleanup-data',
        'aggregate-data',
        'run-scheduled-tasks',
      ],
    });
  } catch (error) {
    return NextResponse.json(
      {
        success: false,
        error: 'Failed to check status',
      },
      { status: 500 }
    );
  }
}
