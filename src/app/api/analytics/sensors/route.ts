import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { Prisma } from '@prisma/client';
import { startOfDay, subDays } from 'date-fns';
import { getLogger } from '@/lib/logger';

export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const timeframe = searchParams.get('timeframe') || '24h';
    const sensorId = searchParams.get('sensorId');
    const roomId = searchParams.get('roomId');

    let startDate: Date;
    let endDate: Date = new Date();

    switch (timeframe) {
      case '1h':
        startDate = new Date(endDate.getTime() - 60 * 60 * 1000);
        break;
      case '24h':
        startDate = startOfDay(subDays(endDate, 1));
        break;
      case '7d':
        startDate = startOfDay(subDays(endDate, 7));
        break;
      case '30d':
        startDate = startOfDay(subDays(endDate, 30));
        break;
      default:
        startDate = startOfDay(subDays(endDate, 1));
    }

    // Build where clause for sensor analytics
    const whereClause: any = {
      timestamp: {
        gte: startDate,
        lte: endDate,
      },
    };

    // Resolve the room's sensors once; every section below scopes to
    // this list. An empty list means the room has no sensors, so the
    // queries must match nothing — never fall through to unfiltered.
    let roomSensorIds: string[] | null = null;
    if (!sensorId && roomId) {
      const sensors = await prisma.sensor.findMany({
        where: { locationId: roomId },
        select: { id: true },
      });
      roomSensorIds = sensors.map(s => s.id);
    }

    if (sensorId) {
      whereClause.sensorId = sensorId;
    } else if (roomSensorIds !== null) {
      whereClause.sensorId = { in: roomSensorIds };
    }

    // Get sensor analytics data
    const analytics = await prisma.sensorAnalytics.findMany({
      where: whereClause,
      include: {
        sensor: {
          include: {
            room: true,
          },
        },
      },
      orderBy: { timestamp: 'desc' },
      take: 1000,
    });

    // Get summary statistics
    const summary = {
      totalReadings: analytics.length,
      statusDistribution: analytics.reduce((acc, item) => {
        const status = item.status;
        acc[status] = (acc[status] || 0) + 1;
        return acc;
      }, {} as Record<string, number>),
      avgReading: analytics.length > 0
        ? analytics.reduce((acc, item) => acc + item.reading, 0) / analytics.length
        : 0,
      avgAnomalyScore: (() => {
        const scored = analytics.filter(a => a.anomalyScore !== null);
        return scored.length > 0
          ? scored.reduce((acc, item) => acc + (item.anomalyScore || 0), 0) / scored.length
          : 0;
      })(),
    };

    // Get time-series data for charts
    const timeSeriesData = await prisma.$queryRaw`
      SELECT
        strftime('%Y-%m-%d %H:00:00', timestamp / 1000, 'unixepoch') as hour,
        sensorId,
        AVG(reading) as avgReading,
        MIN(reading) as minReading,
        MAX(reading) as maxReading,
        AVG(anomalyScore) as avgAnomaly,
        COUNT(*) as count
      FROM SensorAnalytics
      WHERE timestamp >= ${startDate.getTime()} AND timestamp <= ${endDate.getTime()}
      ${sensorId
        ? Prisma.sql`AND sensorId = ${sensorId}`
        : roomSensorIds !== null
          ? roomSensorIds.length > 0
            ? Prisma.sql`AND sensorId IN (${Prisma.join(roomSensorIds)})`
            : Prisma.sql`AND 1=0`
          : Prisma.empty}
      GROUP BY hour, sensorId
      ORDER BY hour ASC
    ` as any[];

    // Prisma returns COUNT(*) as BigInt on SQLite; JSON cannot serialize it.
    for (const row of timeSeriesData) row.count = Number(row.count);

    // Get sensor-specific stats
    const sensorStats: Record<string, any> = {};
    for (const reading of analytics) {
      const sid = reading.sensorId;
      if (!sensorStats[sid]) {
        sensorStats[sid] = {
          sensorId: sid,
          sensorName: reading.sensor.name,
          sensorType: reading.sensor.type,
          room: reading.sensor.room?.name || 'Unknown',
          totalReadings: 0,
          readings: [],
          statuses: {},
          avgReading: 0,
          avgAnomaly: 0,
          anomalyCount: 0,
        };
      }
      sensorStats[sid].readings.push(reading.reading);
      sensorStats[sid].totalReadings++;
      sensorStats[sid].statuses[reading.status] = (sensorStats[sid].statuses[reading.status] || 0) + 1;
      if (reading.anomalyScore !== null) {
        sensorStats[sid].avgAnomaly += reading.anomalyScore;
        sensorStats[sid].anomalyCount++;
      }
    }

    // Calculate averages — the anomaly average divides by the number of
    // readings that actually carry a score, not by all readings.
    Object.values(sensorStats).forEach((stats: any) => {
      if (stats.readings.length > 0) {
        stats.avgReading = stats.readings.reduce((a: number, b: number) => a + b, 0) / stats.readings.length;
      }
      stats.avgAnomaly = stats.anomalyCount > 0 ? stats.avgAnomaly / stats.anomalyCount : 0;
      delete stats.anomalyCount;
    });

    // Get alerts from sensor readings
    const alerts = await prisma.alert.findMany({
      where: {
        createdAt: {
          gte: startDate,
          lte: endDate,
        },
        ...(sensorId
          ? { sensorId }
          : roomSensorIds !== null
            ? { sensorId: { in: roomSensorIds } }
            : {}),
      },
      orderBy: { createdAt: 'desc' },
      take: 50,
      include: {
        sensor: true,
      },
    });

    return NextResponse.json({
      success: true,
      data: {
        analytics: analytics.slice(0, 200),
        summary,
        timeSeriesData,
        sensorStats: Object.values(sensorStats),
        alerts: alerts.slice(0, 50),
        timeframe,
        dateRange: {
          start: startDate,
          end: endDate,
        },
      },
    });
  } catch (error) {
    getLogger().error('analytics_sensors_fetch_failed', { error: error instanceof Error ? error.message : 'unknown' });
    return NextResponse.json(
      {
        success: false,
        error: 'Failed to fetch sensor analytics',
        message: error instanceof Error ? error.message : 'Unknown error',
      },
      { status: 500 }
    );
  }
}

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const { sensorId, reading, value, status, threshold, anomalyScore, temperature, humidity } = body;

    if (!sensorId || reading === undefined || !status) {
      return NextResponse.json(
        {
          success: false,
          error: 'Missing required fields: sensorId, reading, status',
        },
        { status: 400 }
      );
    }

    // Verify sensor exists
    const sensor = await prisma.sensor.findUnique({
      where: { id: sensorId },
    });

    if (!sensor) {
      return NextResponse.json(
        {
          success: false,
          error: 'Sensor not found',
        },
        { status: 404 }
      );
    }

    const analytics = await prisma.sensorAnalytics.create({
      data: {
        sensorId,
        reading: Number(reading),
        value: value || {},
        status,
        threshold: threshold ? Number(threshold) : null,
        anomalyScore: anomalyScore !== undefined ? Number(anomalyScore) : null,
        temperature: temperature !== undefined ? Number(temperature) : null,
        humidity: humidity !== undefined ? Number(humidity) : null,
        timestamp: new Date(),
      },
      include: {
        sensor: true,
      },
    });

    return NextResponse.json({
      success: true,
      data: analytics,
    });
  } catch (error) {
    getLogger().error('analytics_sensors_create_failed', { error: error instanceof Error ? error.message : 'unknown' });
    return NextResponse.json(
      {
        success: false,
        error: 'Failed to create sensor analytics',
        message: error instanceof Error ? error.message : 'Unknown error',
      },
      { status: 500 }
    );
  }
}
