import axios from 'axios';
import {
  Report,
  ReportTemplate,
  AnalyticsData,
  PlantGrowthAnalytics,
  EnvironmentalAnalytics,
  FinancialAnalytics,
  YieldAnalytics,
  ReportParameters,
  ExportOptions,
  ExportFormat,
  ReportsApiResponse
} from './types';
import { API_ORIGIN } from '../../lib/api-origin';
import { getLogger } from '../../lib/logger-browser';

// API Configuration
const API_BASE_URL = `${API_ORIGIN}/api`;

const api = axios.create({
  baseURL: API_BASE_URL,
  timeout: 30000,
  headers: {
    'Content-Type': 'application/json',
  },
});

// Analytics is an optional dashboard surface. Keep a slow or unavailable
// analytics endpoint from making the whole tab look unresponsive.
const analyticsRequestConfig = { timeout: 8000 };

const normalizeReport = (report: any): Report => ({
  ...report,
  createdAt: new Date(report.createdAt),
  updatedAt: new Date(report.updatedAt),
  generatedAt: report.generatedAt ? new Date(report.generatedAt) : undefined,
});

// Request interceptor for authentication
api.interceptors.request.use(
  (config) => {
    const token = localStorage.getItem('auth_token');
    if (token) {
      config.headers.Authorization = `Bearer ${token}`;
    }
    return config;
  },
  (error) => Promise.reject(error)
);

// Response interceptor for error handling
api.interceptors.response.use(
  (response) => response,
  (error) => {
    getLogger().error('api_error', { error: error instanceof Error ? error.message : 'unknown' });
    return Promise.reject(error);
  }
);

// Reports API
export const reportsApi = {
  // Get all reports
  async getReports(params?: {
    page?: number;
    pageSize?: number;
    category?: string;
    type?: string;
    status?: string;
    search?: string;
  }): Promise<{ reports: Report[]; total: number }> {
    try {
      const response = await api.get('/reports', { params });
      return { reports: (response.data.reports || []).map(normalizeReport), total: response.data.total || 0 };
    } catch (error) {
      getLogger().error('failed_to_fetch_reports', { error: error instanceof Error ? error.message : 'unknown' });
      throw error instanceof Error ? error : new Error('Failed to fetch reports');
    }
  },

  // Get single report
  async getReport(id: string): Promise<Report | null> {
    try {
      const response = await api.get(`/reports/${id}`);
      return normalizeReport(response.data);
    } catch (error) {
      getLogger().error('failed_to_fetch_report', { error: error instanceof Error ? error.message : 'unknown' });
      return null;
    }
  },

  // Create new report
  async createReport(report: Partial<Report>): Promise<Report | null> {
    try {
      const response = await api.post('/reports', report);
      return normalizeReport(response.data);
    } catch (error) {
      getLogger().error('failed_to_create_report', { error: error instanceof Error ? error.message : 'unknown' });
      return null;
    }
  },

  // Update report
  async updateReport(id: string, updates: Partial<Report>): Promise<Report | null> {
    try {
      const response = await api.put(`/reports/${id}`, updates);
      return normalizeReport(response.data);
    } catch (error) {
      getLogger().error('failed_to_update_report', { error: error instanceof Error ? error.message : 'unknown' });
      return null;
    }
  },

  // Delete report
  async deleteReport(id: string): Promise<boolean> {
    try {
      await api.delete(`/reports/${id}`);
      return true;
    } catch (error) {
      getLogger().error('failed_to_delete_report', { error: error instanceof Error ? error.message : 'unknown' });
      return false;
    }
  },

  // Generate report
  async generateReport(id: string, parameters?: ReportParameters): Promise<Report | null> {
    try {
      const response = await api.post(`/reports/${id}/generate`, { parameters });
      return normalizeReport(response.data);
    } catch (error) {
      getLogger().error('failed_to_generate_report', { error: error instanceof Error ? error.message : 'unknown' });
      return null;
    }
  },

  // Export report
  async exportReport(id: string, options: ExportOptions): Promise<string | null> {
    try {
      const response = await api.post(`/reports/${id}/export`, options, {
        responseType: 'blob'
      });

      // Create download URL
      const blob = new Blob([response.data]);
      const url = window.URL.createObjectURL(blob);
      return url;
    } catch (error) {
      getLogger().error('failed_to_export_report', { error: error instanceof Error ? error.message : 'unknown' });
      return null;
    }
  },

  // Schedule report
  async scheduleReport(id: string, schedule: any): Promise<boolean> {
    try {
      await api.post(`/reports/${id}/schedule`, schedule);
      return true;
    } catch (error) {
      getLogger().error('failed_to_schedule_report', { error: error instanceof Error ? error.message : 'unknown' });
      return false;
    }
  },

  // Duplicate report
  async duplicateReport(id: string, name?: string): Promise<Report | null> {
    try {
      const response = await api.post(`/reports/${id}/duplicate`, { name });
      return normalizeReport(response.data);
    } catch (error) {
      getLogger().error('failed_to_duplicate_report', { error: error instanceof Error ? error.message : 'unknown' });
      return null;
    }
  },
};

// Report Templates API
export const templatesApi = {
  // Get all templates
  async getTemplates(params?: {
    category?: string;
    type?: string;
    search?: string;
  }): Promise<ReportTemplate[]> {
    try {
      const response = await api.get('/reports/templates', { params });
      return response.data;
    } catch (error) {
      getLogger().error('failed_to_fetch_templates', { error: error instanceof Error ? error.message : 'unknown' });
      return [];
    }
  },

  // Get single template
  async getTemplate(id: string): Promise<ReportTemplate | null> {
    try {
      const response = await api.get(`/reports/templates/${id}`);
      return response.data;
    } catch (error) {
      getLogger().error('failed_to_fetch_template', { error: error instanceof Error ? error.message : 'unknown' });
      return null;
    }
  },

  // Create template from report
  async createTemplate(reportId: string, template: Partial<ReportTemplate>): Promise<ReportTemplate | null> {
    try {
      const response = await api.post(`/reports/templates/from-report/${reportId}`, template);
      return response.data;
    } catch (error) {
      getLogger().error('failed_to_create_template', { error: error instanceof Error ? error.message : 'unknown' });
      return null;
    }
  },

  // Update template
  async updateTemplate(id: string, updates: Partial<ReportTemplate>): Promise<ReportTemplate | null> {
    try {
      const response = await api.put(`/reports/templates/${id}`, updates);
      return response.data;
    } catch (error) {
      getLogger().error('failed_to_update_template', { error: error instanceof Error ? error.message : 'unknown' });
      return null;
    }
  },

  // Delete template
  async deleteTemplate(id: string): Promise<boolean> {
    try {
      await api.delete(`/reports/templates/${id}`);
      return true;
    } catch (error) {
      getLogger().error('failed_to_delete_template', { error: error instanceof Error ? error.message : 'unknown' });
      return false;
    }
  },
};

// The backend answers financial requests with an explicit
// { available: false, message } marker when no financial data source
// exists. That message is part of the result — callers that can render
// an honest empty state should use getFinancialResult() so it is not
// discarded. getFinancial() keeps the older null-on-unavailable
// contract for callers that already render their own empty state.
export interface FinancialUnavailable {
  available: false;
  message: string;
}

export type FinancialAnalyticsResult = FinancialAnalytics | FinancialUnavailable;

const FINANCIAL_UNAVAILABLE_FALLBACK =
  'Financial analytics are unavailable: no financial data is available for the selected period.';

type FinancialParams = {
  dateRange: { start: Date; end: Date };
  type?: 'monthly' | 'quarterly' | 'yearly';
};

async function fetchFinancial(
  params?: FinancialParams,
): Promise<FinancialAnalyticsResult | null> {
  try {
    const response = await api.get('/analytics/financial', { params, ...analyticsRequestConfig });
    if ((response.data as any)?.available === false) {
      return {
        available: false,
        message:
          typeof response.data.message === 'string' && response.data.message
            ? response.data.message
            : FINANCIAL_UNAVAILABLE_FALLBACK,
      };
    }
    return response.data;
  } catch (error) {
    getLogger().error('failed_to_fetch_financial_analytics', { error: error instanceof Error ? error.message : 'unknown' });
    return null;
  }
}

// Analytics API
export const analyticsApi = {
  // Get overview analytics
  async getOverview(params?: {
    dateRange: { start: Date; end: Date };
    rooms?: string[];
  }): Promise<AnalyticsData | null> {
    try {
      const response = await api.get('/analytics/overview', { params, ...analyticsRequestConfig });
      return response.data;
    } catch (error) {
      getLogger().error('failed_to_fetch_overview_analytics', { error: error instanceof Error ? error.message : 'unknown' });
      return null;
    }
  },

  // Get plant growth analytics
  async getPlantGrowth(params?: {
    plantIds?: string[];
    strainIds?: string[];
    roomIds?: string[];
    dateRange: { start: Date; end: Date };
    growthStages?: string[];
  }): Promise<PlantGrowthAnalytics[]> {
    try {
      const response = await api.get('/analytics/plants/growth', { params, ...analyticsRequestConfig });
      return response.data;
    } catch (error) {
      getLogger().error('failed_to_fetch_plant_growth_analytics', { error: error instanceof Error ? error.message : 'unknown' });
      return [];
    }
  },

  // Get environmental analytics
  async getEnvironmental(params?: {
    roomIds?: string[];
    dateRange: { start: Date; end: Date };
    metrics?: string[];
  }): Promise<EnvironmentalAnalytics[]> {
    try {
      const response = await api.get('/analytics/environmental', { params, ...analyticsRequestConfig });
      return response.data;
    } catch (error) {
      getLogger().error('failed_to_fetch_environmental_analytics', { error: error instanceof Error ? error.message : 'unknown' });
      return [];
    }
  },

  // Get financial analytics, preserving the backend's unavailable
  // message so the UI can show it instead of fabricated zero metrics.
  async getFinancialResult(
    params?: FinancialParams,
  ): Promise<FinancialAnalyticsResult | null> {
    return fetchFinancial(params);
  },

  // Get financial analytics
  // Legacy contract: an unavailable result maps to null (empty state).
  async getFinancial(params?: FinancialParams): Promise<FinancialAnalytics | null> {
    const result = await fetchFinancial(params);
    if (!result || (result as FinancialUnavailable).available === false) return null;
    return result as FinancialAnalytics;
  },

  // Get yield analytics
  async getYield(params?: {
    strainIds?: string[];
    roomIds?: string[];
    dateRange: { start: Date; end: Date };
  }): Promise<YieldAnalytics | null> {
    try {
      const response = await api.get('/analytics/yield', { params, ...analyticsRequestConfig });
      // Explicit { available: false } marker (no harvests recorded yet)
      // maps to the empty state.
      if ((response.data as any)?.available === false) return null;
      return response.data;
    } catch (error) {
      getLogger().error('failed_to_fetch_yield_analytics', { error: error instanceof Error ? error.message : 'unknown' });
      return null;
    }
  },

  // Get real-time metrics
  async getRealTimeMetrics(): Promise<any> {
    try {
      const response = await api.get('/analytics/realtime', analyticsRequestConfig);
      return response.data;
    } catch (error) {
      getLogger().error('failed_to_fetch_real_time_metrics', { error: error instanceof Error ? error.message : 'unknown' });
      return null;
    }
  },

  // Get insights
  async getInsights(params?: {
    type?: string;
    severity?: string;
    dateRange?: { start: Date; end: Date };
  }): Promise<any[]> {
    try {
      const response = await api.get('/analytics/insights', { params, ...analyticsRequestConfig });
      return response.data;
    } catch (error) {
      getLogger().error('failed_to_fetch_insights', { error: error instanceof Error ? error.message : 'unknown' });
      return [];
    }
  },

  // Get predictions
  async getPredictions(params?: {
    type: string;
    horizon: string;
    confidence?: number;
  }): Promise<any[]> {
    try {
      const response = await api.get('/analytics/predictions', { params, ...analyticsRequestConfig });
      return response.data;
    } catch (error) {
      getLogger().error('failed_to_fetch_predictions', { error: error instanceof Error ? error.message : 'unknown' });
      return [];
    }
  },
};

// Data Export API
export const exportApi = {
  // Export raw data
  async exportData(params: {
    type: 'plants' | 'sensors' | 'environmental' | 'financial' | 'yield' | 'all';
    format: ExportFormat;
    filters?: any;
    dateRange?: { start: Date; end: Date };
  }): Promise<string | null> {
    try {
      const format = params.format === 'excel' ? 'xlsx' : params.format;
      const response = await api.post('/export/create', {
        format,
        filters: {
          ...(params.filters || {}),
          ...(params.dateRange ? {
            dateRange: {
              start: params.dateRange.start.toISOString(),
              end: params.dateRange.end.toISOString(),
            },
          } : {}),
        },
        includeMetadata: true,
      });
      const jobId = response.data?.jobId;
      if (!jobId) return null;
      for (let attempt = 0; attempt < 40; attempt += 1) {
        const download = await api.get(`/export/${jobId}`, {
          responseType: 'blob',
          validateStatus: (status) => status === 200 || status === 202,
        });
        if (download.status === 200) return window.URL.createObjectURL(new Blob([download.data]));
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
      throw new Error('Export job did not complete within 10 seconds.');
    } catch (error) {
      getLogger().error('failed_to_export_data', { error: error instanceof Error ? error.message : 'unknown' });
      return null;
    }
  },

  // Get export history
  async getExportHistory(): Promise<any[]> {
    try {
      const response = await api.get('/export/history');
      return response.data;
    } catch (error) {
      getLogger().error('failed_to_fetch_export_history', { error: error instanceof Error ? error.message : 'unknown' });
      return [];
    }
  },

  // Download previous export
  async downloadExport(exportId: string): Promise<string | null> {
    try {
      const response = await api.get(`/export/${exportId}`, {
        responseType: 'blob'
      });

      const blob = new Blob([response.data]);
      const url = window.URL.createObjectURL(blob);
      return url;
    } catch (error) {
      getLogger().error('failed_to_download_export', { error: error instanceof Error ? error.message : 'unknown' });
      return null;
    }
  },
};

export default api;
