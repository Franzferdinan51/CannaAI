import React, { Suspense, lazy } from 'react';
import { getLogger } from './lib/logger-browser';
import { DialogHost } from './lib/dialogs';
import { BrowserRouter as Router, Routes, Route, Navigate } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Toaster } from 'react-hot-toast';

// Error Boundary Component
class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { hasError: boolean; error?: Error }
> {
  declare state: { hasError: boolean; error?: Error };
  declare props: { children: React.ReactNode };
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError(error: Error) {
    return { hasError: true, error };
  }

  override componentDidCatch(error: Error, errorInfo: React.ErrorInfo) {
    getLogger().error('error_caught_by_boundary', { error: error instanceof Error ? error.message : 'unknown', componentStackLength: errorInfo.componentStack?.length ?? 0 });
  }

  override render() {
    if (this.state.hasError) {
      return (
        <div className="flex-1 flex items-center justify-center bg-gray-900 text-white">
          <div className="text-center max-w-md p-6">
            <h2 className="text-2xl font-bold mb-4">Something went wrong</h2>
            <p className="text-gray-400 mb-6">
              An error occurred while loading this component.
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="px-4 py-2 bg-emerald-600 text-white rounded-lg hover:bg-emerald-700"
            >
              Reload Page
            </button>
            <pre className="mt-4 p-4 bg-gray-800 rounded text-left text-xs overflow-auto whitespace-pre-wrap">
              {this.state.error?.message || this.state.error?.stack || 'No error details were provided.'}
            </pre>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}

// Loading Component
const LoadingSpinner: React.FC<{ message?: string }> = ({
  message = 'Loading...'
}) => (
  <div className="flex-1 flex items-center justify-center bg-gray-900">
    <div className="text-center">
      <div className="w-12 h-12 border-4 border-emerald-500 border-t-transparent rounded-full animate-spin mx-auto mb-4"></div>
      <p className="text-gray-400">{message}</p>
    </div>
  </div>
);

// Lazy load components for better performance
const Layout = lazy(() => import('./components/Layout'));
const Dashboard = lazy(() => import('./components/dashboard/Dashboard'));
const Scanner = lazy(() => import('./components/scanner/Scanner'));
const Plants = lazy(() => import('./components/plants/Plants'));
const Sensors = lazy(() => import('./components/sensors').then(module => ({ default: module.default })));
const Reports = lazy(() => import('./components/reports/Reports'));
const Harvest = lazy(() => import('./components/harvest/Harvest'));
// Use the full chat surface so image attachments and local vision providers
// are available from the shipped route, rather than the old text-only shell.
const Chat = lazy(() => import('./components/chat/ChatInterface'));
const Settings = lazy(() => import('./components/settings/Settings'));
const Automation = lazy(() => import('./components/automation/AutomationSimple').then(module => ({ default: module.default })));
const Advisors = lazy(() => import('./components/advisors/LocalMoaAdvisors'));
const NotFound = lazy(() => import('./components/NotFound'));
const NutrientCalculator = lazy(() => import('./components/tools/NutrientCalculator'));
const InventoryManager = lazy(() => import('./components/tools/InventoryManager'));
const CostsTracker = lazy(() => import('./components/tools/CostsTracker'));
const CloningTracker = lazy(() => import('./components/tools/CloningTracker'));
const LogisticsTracker = lazy(() => import('./components/tools/LogisticsTracker'));
const BatchPhotoAnalysis = lazy(() => import('./components/tools/BatchPhotoAnalysis'));
const LiveVision = lazy(() => import('./components/live-vision/LiveVision'));
const Breeding = lazy(() => import('./components/breeding/Breeding'));
const Canopy = lazy(() => import('./components/canopy/Canopy'));
const DataTools = lazy(() => import('./components/data/DataTools'));
const Schedules = lazy(() => import('./components/schedules/Schedules'));
const Insights = lazy(() => import('./components/insights/Insights'));

import { SocketProvider } from './contexts/SocketContext';

import './index.css';

// Create React Query client
const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 1,
      refetchOnWindowFocus: false,
      staleTime: 5 * 60 * 1000, // 5 minutes
    },
  },
});

// Socket connection wrapper
function AppWithSocket() {
  return (
    <ErrorBoundary>
      <Router>
        <Suspense fallback={<LoadingSpinner message="Loading layout..." />}>
          <Layout>
            <Suspense fallback={<LoadingSpinner />}>
              <Routes>
                {/* Redirect the application root to the primary dashboard. */}
                <Route path="/" element={<Navigate to="/dashboard" replace />} />

                {/* Main Application Routes */}
                <Route path="/dashboard" element={<Dashboard />} />
                <Route path="/scanner" element={<Scanner />} />
                <Route path="/plants" element={<Plants />} />
                <Route path="/harvest" element={<Harvest />} />
                <Route path="/sensors" element={<Sensors />} />
                <Route path="/reports" element={<Reports />} />
                <Route path="/chat" element={<Chat />} />
                <Route path="/settings" element={<Settings />} />
                <Route path="/automation" element={<Automation />} />
                <Route path="/advisors" element={<Advisors />} />
                <Route path="/tools/nutrient-calculator" element={<NutrientCalculator />} />
                <Route path="/tools/inventory" element={<InventoryManager />} />
                <Route path="/tools/costs" element={<CostsTracker />} />
                <Route path="/cloning" element={<CloningTracker />} />
                <Route path="/tools/logistics" element={<LogisticsTracker />} />
                <Route path="/tools/batch-analysis" element={<BatchPhotoAnalysis />} />
                <Route path="/live-vision" element={<LiveVision />} />
                <Route path="/breeding" element={<Breeding />} />
                <Route path="/canopy" element={<Canopy />} />
                <Route path="/data" element={<DataTools />} />
                <Route path="/schedules" element={<Schedules />} />
                <Route path="/insights" element={<Insights />} />

                {/* Nested routes for specific functionality */}
                <Route path="/plants/:plantId" element={<Plants />} />
                <Route path="/sensors/:sensorId" element={<Sensors />} />
                <Route path="/automation/:system" element={<Automation />} />

                {/* Legacy route support */}
                <Route path="/analytics" element={<Navigate to="/reports" replace />} />
                <Route path="/assistant" element={<Navigate to="/chat" replace />} />

                {/* 404 fallback */}
                <Route path="*" element={<NotFound />} />
              </Routes>
            </Suspense>
          </Layout>
        </Suspense>

        {/* Global in-app confirm/prompt dialogs */}
        <DialogHost />

        {/* Global Toast Notifications */}
        <Toaster
          position="top-right"
          toastOptions={{
            duration: 4000,
            style: {
              background: '#1f2937',
              color: '#f3f4f6',
              border: '1px solid #374151',
            },
            success: {
              iconTheme: {
                primary: '#10b981',
                secondary: '#1f2937',
              },
            },
            error: {
              iconTheme: {
                primary: '#ef4444',
                secondary: '#1f2937',
              },
            },
            loading: {
              iconTheme: {
                primary: '#f59e0b',
                secondary: '#1f2937',
              },
            },
          }}
        />
      </Router>
    </ErrorBoundary>
  );
}

function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <SocketProvider>
        <AppWithSocket />
      </SocketProvider>
    </QueryClientProvider>
  );
}

export default App;
