// Main Sensors Component - Comprehensive Sensor Monitoring System
import React, { useState, useEffect, useCallback, useRef } from 'react';
import { useParams } from 'react-router-dom';
import { useSocketContext } from '../../contexts/SocketContext';
import { getLogger } from '../../lib/logger-browser';

// Import all sensor components
import SensorDashboard from './SensorDashboard';
import SensorConfiguration from './SensorConfig';
import SensorAlerts from './SensorAlerts';
import SensorAnalytics from './SensorAnalytics';
import SensorMap from './SensorMap';
import sensorAPI from './api';

// Import types
import {
  SensorConfig,
  RoomConfig,
  SensorData,
  SensorAlert,
  NotificationData,
  SystemHealth
} from './types';

import {
  Activity,
  BarChart3,
  MapPin,
  Bell,
  Settings,
  Plus,
  AlertTriangle,
  TrendingUp,
  Wifi,
  Battery,
  Thermometer,
  Droplets,
  Wind,
  Sun,
  Beaker,
  Gauge
} from 'lucide-react';

interface SensorsProps {
  className?: string;
  initialView?: 'dashboard' | 'config' | 'alerts' | 'analytics' | 'map';
}

const Sensors: React.FC<SensorsProps> = ({
  className = '',
  initialView = 'dashboard'
}) => {
  const { lastSensorData, isConnected } = useSocketContext();
  const { sensorId } = useParams<{ sensorId: string }>();
  const appliedSensorId = useRef<string | undefined>(undefined);

  // State management
  const [activeView, setActiveView] = useState<'dashboard' | 'config' | 'alerts' | 'analytics' | 'map'>(initialView);
  const [sensors, setSensors] = useState<SensorConfig[]>([]);
  const [rooms, setRooms] = useState<RoomConfig[]>([]);
  const [dashboardRoom, setDashboardRoom] = useState('all');
  const [selectedSensor, setSelectedSensor] = useState<SensorConfig | null>(null);
  const [isCreatingSensor, setIsCreatingSensor] = useState(false);
  const [systemHealth, setSystemHealth] = useState<SystemHealth | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const withTimeout = useCallback(<T,>(promise: Promise<T>, timeoutMs: number): Promise<T> => (
    Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        window.setTimeout(() => reject(new Error('Sensor request timed out')), timeoutMs);
      }),
    ])
  ), []);

  const loadInitialData = useCallback(async () => {
    try {
      setIsLoading(true);
      setError(null);

      // Load sensors and rooms in parallel
      const [sensorsResult, roomsResult] = await Promise.allSettled([
        // Local SQLite may be cold after the first request. Do not turn a
        // valid but slow local response into a misleading empty dashboard.
        withTimeout(sensorAPI.sensors.getSensors(), 60000),
        withTimeout(sensorAPI.rooms.getRooms(), 60000),
      ]);

      const sensorsData = sensorsResult.status === 'fulfilled' ? sensorsResult.value : [];
      const roomsData = roomsResult.status === 'fulfilled' ? roomsResult.value : [];

      setSensors(sensorsData);
      setRooms(roomsData);
      const primaryFailures = [sensorsResult, roomsResult].filter(
        (result): result is PromiseRejectedResult => result.status === 'rejected'
      );
      setError(primaryFailures.length > 0
        ? 'Sensor data is temporarily unavailable. Check the local backend and try again.'
        : null);
      // Render the primary sensor workspace immediately; health is advisory.
      setIsLoading(false);

      // Health is optional telemetry. Do not block the sensor UI on a slow or
      // unavailable health provider after the primary sensor data is ready.
      const healthData = await Promise.race([
        withTimeout(sensorAPI.system.getSystemHealth(), 1500),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 1500)),
      ]).catch((err) => {
        getLogger().warn('failed_to_load_system_health', { error: err instanceof Error ? err.message : 'unknown' });
        return null;
      });
      if (healthData) setSystemHealth(healthData);

    } catch (err) {
      getLogger().error('failed_to_load_initial_data', { error: err instanceof Error ? err.message : 'unknown' });
      setError('Failed to load sensor data. Please try again.');
    } finally {
      setIsLoading(false);
    }
  }, [withTimeout]);

  // Load initial data
  useEffect(() => {
    void loadInitialData();
  }, [loadInitialData]);

  // Handle sensor configuration save
  const handleSensorSave = async (sensor: SensorConfig) => {
    try {
      if (selectedSensor && !isCreatingSensor) {
        // Update existing sensor
        await sensorAPI.sensors.updateSensor(sensor.id, sensor);
        // Persist calibration through the dedicated endpoint as well, so the
        // calibration record is saved even if the general update path changes.
        if (sensor.calibration) {
          try {
            await sensorAPI.sensors.calibrateSensor(sensor.id, {
              offset: sensor.calibration.offset,
              slope: sensor.calibration.slope,
              calibrationPoints: sensor.calibration.calibrationPoints,
            });
          } catch (calErr) {
            getLogger().error('failed_to_save_sensor_calibration', { error: calErr instanceof Error ? calErr.message : 'unknown' });
            setError('Sensor saved, but its calibration could not be saved.');
          }
        }
        setSensors(prev => prev.map(s => s.id === sensor.id ? sensor : s));
      } else {
        // Create new sensor
        const newSensor = await sensorAPI.sensors.createSensor(sensor);
        setSensors(prev => [...prev, newSensor]);
      }
      setSelectedSensor(null);
      setIsCreatingSensor(false);
      setActiveView('dashboard');
    } catch (err) {
      getLogger().error('failed_to_save_sensor', { error: err instanceof Error ? err.message : 'unknown' });
      setError('Failed to save sensor configuration.');
    }
  };

  // Handle sensor deletion
  const handleSensorDelete = async (sensorId: string) => {
    try {
      await sensorAPI.sensors.deleteSensor(sensorId);
      setSensors(prev => prev.filter(s => s.id !== sensorId));
      if (selectedSensor?.id === sensorId) {
        setSelectedSensor(null);
        setIsCreatingSensor(false);
      }
    } catch (err) {
      getLogger().error('failed_to_delete_sensor', { error: err instanceof Error ? err.message : 'unknown' });
      setError('Failed to delete sensor.');
    }
  };

  // Handle room selection
  const handleRoomSelect = (roomId: string) => {
    const room = rooms.find(r => r.id === roomId);
    if (room) {
      setDashboardRoom(room.name);
      setActiveView('dashboard');
    }
  };

  // Handle sensor selection
  const handleSensorSelect = (sensorId: string) => {
    const sensor = sensors.find(s => s.id === sensorId);
    if (sensor) {
      setIsCreatingSensor(false);
      setSelectedSensor(sensor);
      setActiveView('config');
    }
  };

  // Deep link: /sensors/:sensorId selects that sensor once per distinct id
  // (ref guard, so later list updates do not steal the user's current view).
  useEffect(() => {
    if (!sensorId || isLoading) return;
    if (appliedSensorId.current === sensorId) return;
    appliedSensorId.current = sensorId;
    if (sensors.some(s => s.id === sensorId)) {
      handleSensorSelect(sensorId);
    } else {
      setError(`Sensor ${sensorId} was not found.`);
    }
  }, [sensorId, isLoading, sensors]);

  // Navigation items
  const navItems = [
    {
      id: 'dashboard',
      label: 'Dashboard',
      icon: <Activity className="w-5 h-5" />,
      description: 'Real-time sensor monitoring'
    },
    {
      id: 'map',
      label: 'Map',
      icon: <MapPin className="w-5 h-5" />,
      description: 'Sensor location view'
    },
    {
      id: 'analytics',
      label: 'Analytics',
      icon: <BarChart3 className="w-5 h-5" />,
      description: 'Historical data analysis'
    },
    {
      id: 'alerts',
      label: 'Alerts',
      icon: <AlertTriangle className="w-5 h-5" />,
      description: 'Notifications and warnings'
    },
    {
      id: 'config',
      label: 'Configuration',
      icon: <Settings className="w-5 h-5" />,
      description: 'Sensor management'
    }
  ];

  // Sensor statistics
  const sensorStats = {
    total: sensors.length,
    online: sensors.filter(s => s.enabled).length,
    offline: sensors.filter(s => !s.enabled).length,
    alerts: sensors.filter(s => s.alerts.some(a => a.enabled)).length
  };

  // Get sensor type counts
  const sensorTypeCounts = sensors.reduce((acc, sensor) => {
    acc[sensor.type] = (acc[sensor.type] || 0) + 1;
    return acc;
  }, {} as Record<string, number>);

  // Get sensor type icon
  const getSensorTypeIcon = (type: string) => {
    switch (type) {
      case 'temperature': return <Thermometer className="w-4 h-4 text-orange-400" />;
      case 'humidity': return <Droplets className="w-4 h-4 text-blue-400" />;
      case 'ph': return <Beaker className="w-4 h-4 text-cyan-400" />;
      case 'ec': return <Gauge className="w-4 h-4 text-purple-400" />;
      case 'co2': return <Wind className="w-4 h-4 text-emerald-400" />;
      case 'light_intensity': return <Sun className="w-4 h-4 text-yellow-400" />;
      default: return <Activity className="w-4 h-4 text-gray-400" />;
    }
  };

  if (isLoading) {
    return (
      <div className={`flex-1 flex items-center justify-center bg-gray-900 ${className}`}>
        <div className="text-center">
          <Activity className="w-12 h-12 text-emerald-400 animate-spin mx-auto mb-4" />
          <p className="text-gray-400">Loading sensor system...</p>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className={`flex-1 flex items-center justify-center bg-gray-900 ${className}`}>
        <div className="text-center max-w-md">
          <AlertTriangle className="w-12 h-12 text-red-400 mx-auto mb-4" />
          <h3 className="text-lg font-medium text-white mb-2">Error</h3>
          <p className="text-gray-400 mb-4">{error}</p>
          <button
            type="button"
            onClick={loadInitialData}
            className="px-4 py-2 bg-emerald-600 text-white rounded-lg hover:bg-emerald-700"
          >
            Retry
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className={`flex flex-col h-full bg-gray-900 ${className}`}>
      {/* Header */}
      <div className="bg-gray-800 border-b border-gray-700 px-4 py-4 sm:px-6">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-4">
            <div className="flex items-center gap-3">
              <Activity className="w-8 h-8 text-emerald-400" />
              <div>
                <h1 className="text-2xl font-bold text-white">Sensor System</h1>
                <p className="text-sm text-gray-400">Environmental monitoring and control</p>
              </div>
            </div>

            {/* Quick Stats */}
            <div className="flex flex-wrap items-center gap-4 sm:ml-8 sm:gap-6">
              <div className="flex items-center gap-2">
                <Activity className="w-4 h-4 text-gray-400" />
                <span className="text-sm text-gray-300">{sensorStats.total} sensors</span>
              </div>
              <div className="flex items-center gap-2">
                <Wifi className="w-4 h-4 text-emerald-400" />
                <span className="text-sm text-gray-300">{sensorStats.online} online</span>
              </div>
              <div className="flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 text-yellow-400" />
                <span className="text-sm text-gray-300">{sensorStats.alerts} alerts</span>
              </div>
              <div className={`flex items-center gap-2 px-2 py-1 rounded ${isConnected ? 'bg-emerald-900/30' : 'bg-red-900/30'}`}>
                <div className={`w-2 h-2 rounded-full ${isConnected ? 'bg-emerald-400' : 'bg-red-400'}`} />
                <span className={`text-sm ${isConnected ? 'text-emerald-400' : 'text-red-400'}`}>
                  {isConnected ? 'Live' : 'Offline'}
                </span>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setSelectedSensor(null);
                setActiveView('config');
              }}
              className="flex items-center gap-2 px-4 py-2 bg-emerald-600 text-white rounded-lg hover:bg-emerald-700"
            >
              <Plus className="w-4 h-4" />
              Add Sensor
            </button>
          </div>
        </div>

        {/* Navigation Tabs */}
        <div className="mt-4 flex flex-wrap items-center gap-1">
          {navItems.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setActiveView(item.id as any)}
              className={`flex items-center gap-2 px-4 py-2 rounded-lg transition-colors ${
                activeView === item.id
                  ? 'bg-emerald-600 text-white'
                  : 'text-gray-400 hover:bg-gray-700 hover:text-white'
              }`}
            >
              {item.icon}
              <span>{item.label}</span>
            </button>
          ))}

          {/* Sensor Type Distribution */}
          <div className="ml-auto flex flex-wrap items-center gap-2">
            {Object.entries(sensorTypeCounts).slice(0, 4).map(([type, count]) => (
              <div key={type} className="flex items-center gap-1 px-2 py-1 bg-gray-700 rounded">
                {getSensorTypeIcon(type)}
                <span className="text-xs text-gray-300">{count}</span>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Main Content */}
      <div className="flex-1 overflow-hidden">
        {activeView === 'dashboard' && (
          <SensorDashboard
            sensors={sensors}
            rooms={rooms}
            error={error}
            initialRoom={dashboardRoom}
            onRefresh={loadInitialData}
            onSensorSelect={handleSensorSelect}
          />
        )}

        {activeView === 'map' && (
          <SensorMap
            rooms={rooms}
            sensors={sensors}
            onRoomSelect={handleRoomSelect}
            onSensorSelect={handleSensorSelect}
          />
        )}

        {activeView === 'analytics' && (
          <SensorAnalytics
            rooms={rooms}
            sensors={sensors}
          />
        )}

        {activeView === 'alerts' && (
          <SensorAlerts
            sensors={sensors}
            onSettingsClick={() => setActiveView('config')}
          />
        )}

        {activeView === 'config' && (
          <div className="h-full overflow-y-auto p-4 sm:p-6">
            {selectedSensor ? (
              <SensorConfiguration
                sensor={selectedSensor}
                onSave={handleSensorSave}
                onCancel={() => {
                  setSelectedSensor(null);
                  setIsCreatingSensor(false);
                  setActiveView('dashboard');
                }}
                rooms={rooms}
              />
            ) : (
              <div className="max-w-4xl mx-auto">
                <div className="flex items-center justify-between mb-6">
                  <div>
                    <h2 className="text-2xl font-bold text-white mb-2">Sensor Configuration</h2>
                    <p className="text-gray-400">Manage and configure your sensor network</p>
                  </div>
                  <button
                    onClick={() => {
                      setIsCreatingSensor(true);
                      setSelectedSensor({
                        id: '',
                        name: '',
                        type: 'temperature',
                        location: '',
                        roomName: rooms[0]?.name || '',
                        enabled: true,
                        alerts: [],
                        dataHistory: []
                      });
                    }}
                    type="button"
                    className="flex items-center gap-2 px-4 py-2 bg-emerald-600 text-white rounded-lg hover:bg-emerald-700"
                  >
                    <Plus className="w-4 h-4" />
                    New Sensor
                  </button>
                </div>

                {/* Sensors Grid */}
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                  {sensors.map((sensor) => (
                    <div
                      key={sensor.id}
                      className="bg-gray-800 border border-gray-700 rounded-xl p-4 hover:border-gray-600 cursor-pointer"
                      onClick={() => setSelectedSensor(sensor)}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter' || event.key === ' ') {
                          event.preventDefault();
                          setSelectedSensor(sensor);
                        }
                      }}
                      role="button"
                      tabIndex={0}
                      aria-label={`Configure ${sensor.name}`}
                    >
                      <div className="flex items-start justify-between mb-3">
                        <div className="flex items-center gap-2">
                          {getSensorTypeIcon(sensor.type)}
                          <div>
                            <h4 className="text-sm font-medium text-white">{sensor.name}</h4>
                            <p className="text-xs text-gray-400">{sensor.type}</p>
                          </div>
                        </div>
                        <div className={`w-2 h-2 rounded-full ${sensor.enabled ? 'bg-emerald-400' : 'bg-red-400'}`} />
                      </div>
                      <div className="space-y-1 text-xs text-gray-400">
                        <p>Location: {sensor.location}</p>
                        <p>Room: {sensor.roomName}</p>
                        {sensor.batteryLevel && <p>Battery: {sensor.batteryLevel}%</p>}
                      </div>
                      {sensor.alerts.some(a => a.enabled) && (
                        <div className="mt-3 flex items-center gap-1 text-yellow-400 text-xs">
                          <AlertTriangle className="w-3 h-3" />
                          <span>Alerts configured</span>
                        </div>
                      )}
                    </div>
                  ))}
                </div>

                {sensors.length === 0 && (
                  <div className="text-center py-12">
                    <Activity className="w-16 h-16 mx-auto mb-4 text-gray-600" />
                    <h3 className="text-lg font-medium text-gray-400 mb-2">No sensors configured</h3>
                    <p className="text-gray-500 mb-4">Add your first sensor to start monitoring</p>
                    <button
                      type="button"
                      onClick={() => {
                        setIsCreatingSensor(true);
                        setSelectedSensor({
                          id: '',
                          name: '',
                          type: 'temperature',
                          location: '',
                          roomName: rooms[0]?.name || '',
                          enabled: true,
                          alerts: [],
                          dataHistory: []
                        });
                        setActiveView('config');
                      }}
                      className="px-4 py-2 bg-emerald-600 text-white rounded-lg hover:bg-emerald-700"
                    >
                      Add First Sensor
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};

export default Sensors;

// Export individual components
export {
  SensorDashboard,
  SensorConfiguration,
  SensorAlerts,
  SensorAnalytics,
  SensorMap,
  sensorAPI
};

// Export types
export type {
  SensorConfig,
  RoomConfig,
  SensorData,
  SensorAlert,
  NotificationData,
  SystemHealth,
  SensorType,
  AlertSeverity,
  AlertType,
  CalibrationPoint,
  SensorCalibration,
  SensorMaintenance
} from './types';
