import axios, { AxiosResponse } from 'axios';
import {
  Plant,
  PlantStrain,
  PlantFilter,
  PlantSearchResult,
  PlantFormData,
  StrainFormData,
  PlantInventory,
  AnalysisResult,
  PlantsResponse,
  PlantResponse,
  StrainsResponse,
  AnalysisResponse,
  PlantAPIResponse,
  EnvironmentalData,
  PlantImage,
  PlantTask,
  PlantAction,
  PlantLocation,
  SearchFacets
} from './types';
import { API_ORIGIN } from '../../lib/api-origin';
import { getLogger } from '../../lib/logger-browser';

const emptySearchFacets = (): SearchFacets => ({
  strains: [], stages: [], healthStatuses: [], locations: [], tags: [],
});

const emptyPlantInventory = (): PlantInventory => ({
  totalPlants: 0,
  activePlants: 0,
  archivedPlants: 0,
  byStage: {
    germination: 0, seedling: 0, vegetative: 0, 'pre-flowering': 0,
    flowering: 0, ripening: 0, harvesting: 0, cured: 0, archived: 0,
  },
  byHealth: { excellent: 0, good: 0, fair: 0, poor: 0, critical: 0 },
  byLocation: {},
  byStrain: {},
  estimatedYield: 0,
  averageHealth: 0,
  upcomingTasks: 0,
  overdueTasks: 0,
});

// API base URL - adjust as needed for your environment
const API_BASE_URL = API_ORIGIN;

// A cold local SQLite/agent stack can take tens of seconds while it wakes or
// initializes. Keep the UI from converting that valid response into a network
// error; the screen still exposes its loading state while the request runs.
const PLANTS_REQUEST_TIMEOUT_MS = 60000;
const PLANTS_READ_TIMEOUT_MS = 15000;
const PLANT_ANALYSIS_TIMEOUT_MS = 660000;

class PlantsAPIClient {
  private api = axios.create({
    baseURL: API_BASE_URL,
    timeout: PLANTS_REQUEST_TIMEOUT_MS,
    headers: {
      'Content-Type': 'application/json',
    },
  });

  constructor() {
    // Add request interceptor for error handling
    this.api.interceptors.response.use(
      (response) => response,
      (error) => {
        getLogger().error('plants_api_error', { error: error instanceof Error ? error.message : 'unknown' });
        throw this.handleError(error);
      }
    );
  }

  private handleError(error: any): Error {
    if (error.response) {
      // Server responded with error status
      const message = error.response.data?.error || error.response.statusText || 'Server error';
      return new Error(`API Error (${error.response.status}): ${message}`);
    } else if (error.code === 'ECONNABORTED' || error.code === 'ETIMEDOUT' || /timeout/i.test(error.message || '')) {
      return new Error('Request timed out. Confirm the local service is running and try again.');
    } else if (error.request) {
      // Request was made but no response received
      return new Error('Network error: Unable to reach the CannaAI server. Confirm it is running and try again.');
    } else {
      // Something else happened
      return new Error(`Request error: ${error.message}`);
    }
  }

  // Plant Management
  async getPlants(filter?: PlantFilter): Promise<PlantSearchResult> {
    try {
      const response: AxiosResponse<PlantsResponse> = await this.api.post('/api/plants/search', filter, { timeout: PLANTS_READ_TIMEOUT_MS });

      if (!response.data.success) {
        throw new Error(response.data.error || 'Failed to fetch plants');
      }

      return {
        plants: response.data.data?.plants || [],
        total: response.data.pagination?.total || 0,
        filters: filter || {},
        facets: response.data.data?.facets || emptySearchFacets(),
        took: 0
      };
    } catch (error) {
      getLogger().error('failed_to_fetch_plants', { error: error instanceof Error ? error.message : 'unknown' });
      throw error instanceof Error ? error : new Error('Unknown error fetching plants');
    }
  }

  async getPlant(id: string): Promise<Plant> {
    try {
      const response: AxiosResponse<PlantResponse> = await this.api.get(`/api/plants/${id}`);

      if (!response.data.success) {
        throw new Error(response.data.error || 'Failed to fetch plant');
      }

      return response.data.data!;
    } catch (error) {
      getLogger().error('failed_to_fetch_plant', { error: error instanceof Error ? error.message : 'unknown' });
      throw error instanceof Error ? error : new Error('Unknown error fetching plant');
    }
  }

  async createPlant(formData: PlantFormData): Promise<Plant> {
    try {
      const formDataPayload = new FormData();

      // Add all plant data
      Object.entries(formData).forEach(([key, value]) => {
        if (key === 'images' && Array.isArray(value)) {
          value.forEach((file, index) => {
            formDataPayload.append(`images[${index}]`, file);
          });
        } else if (Array.isArray(value)) {
          formDataPayload.append(key, JSON.stringify(value));
        } else if (typeof value === 'object' && value !== null) {
          formDataPayload.append(key, JSON.stringify(value));
        } else {
          formDataPayload.append(key, String(value));
        }
      });

      const response: AxiosResponse<PlantResponse> = await this.api.post('/api/plants', formDataPayload, {
        headers: {
          'Content-Type': 'multipart/form-data',
        },
      });

      if (!response.data.success) {
        throw new Error(response.data.error || 'Failed to create plant');
      }

      return response.data.data!;
    } catch (error) {
      getLogger().error('failed_to_create_plant', { error: error instanceof Error ? error.message : 'unknown' });
      throw error instanceof Error ? error : new Error('Unknown error creating plant');
    }
  }

  async updatePlant(id: string, updates: Partial<Plant>): Promise<Plant> {
    try {
      const response: AxiosResponse<PlantResponse> = await this.api.put(`/api/plants/${id}`, updates);

      if (!response.data.success) {
        throw new Error(response.data.error || 'Failed to update plant');
      }

      return response.data.data!;
    } catch (error) {
      getLogger().error('failed_to_update_plant', { error: error instanceof Error ? error.message : 'unknown' });
      throw error instanceof Error ? error : new Error('Unknown error updating plant');
    }
  }

  async deletePlant(id: string): Promise<void> {
    try {
      const response: AxiosResponse<PlantAPIResponse> = await this.api.delete(`/api/plants/${id}`);

      if (!response.data.success) {
        throw new Error(response.data.error || 'Failed to delete plant');
      }
    } catch (error) {
      getLogger().error('failed_to_delete_plant', { error: error instanceof Error ? error.message : 'unknown' });
      throw error instanceof Error ? error : new Error('Unknown error deleting plant');
    }
  }

  async archivePlant(id: string): Promise<Plant> {
    try {
      const response: AxiosResponse<PlantResponse> = await this.api.post(`/api/plants/${id}/archive`);

      if (!response.data.success) {
        throw new Error(response.data.error || 'Failed to archive plant');
      }

      return response.data.data!;
    } catch (error) {
      getLogger().error('failed_to_archive_plant', { error: error instanceof Error ? error.message : 'unknown' });
      throw error instanceof Error ? error : new Error('Unknown error archiving plant');
    }
  }

  async restorePlant(id: string): Promise<Plant> {
    try {
      const response: AxiosResponse<PlantResponse> = await this.api.post(`/api/plants/${id}/restore`);

      if (!response.data.success) {
        throw new Error(response.data.error || 'Failed to restore plant');
      }

      return response.data.data!;
    } catch (error) {
      getLogger().error('failed_to_restore_plant', { error: error instanceof Error ? error.message : 'unknown' });
      throw error instanceof Error ? error : new Error('Unknown error restoring plant');
    }
  }

  // Plant Inventory
  async getPlantInventory(): Promise<PlantInventory> {
    try {
      const response: AxiosResponse<PlantsResponse> = await this.api.get('/api/plants/inventory', { timeout: PLANTS_READ_TIMEOUT_MS });

      if (!response.data.success) {
        throw new Error(response.data.error || 'Failed to fetch plant inventory');
      }

      return response.data.data?.inventory || emptyPlantInventory();
    } catch (error) {
      getLogger().error('failed_to_fetch_plant_inventory', { error: error instanceof Error ? error.message : 'unknown' });
      throw error instanceof Error ? error : new Error('Unknown error fetching plant inventory');
    }
  }

  // Grow rooms / locations
  async getRooms(): Promise<PlantLocation[]> {
    try {
      const response: AxiosResponse<PlantAPIResponse> = await this.api.get('/api/rooms', { timeout: PLANTS_READ_TIMEOUT_MS });
      if (!response.data.success) {
        throw new Error(response.data.error || 'Failed to fetch grow rooms');
      }
      const rooms = Array.isArray(response.data.data) ? response.data.data : [];
      return rooms.map((room: any) => ({
        id: String(room.id),
        name: String(room.name || 'Grow room'),
        type: 'tent' as const,
        environment: {
          idealTemperature: { min: 65, max: 85 },
          idealHumidity: { min: 30, max: 65 },
          idealPH: { min: 5.8, max: 6.5 },
          idealEC: { min: 1.0, max: 2.0 },
          lightSchedule: { vegetativeHours: 18, floweringHours: 12, currentSchedule: 18 },
          medium: 'soil' as const,
        },
      }));
    } catch (error) {
      getLogger().error('failed_to_fetch_grow_rooms', { error: error instanceof Error ? error.message : 'unknown' });
      throw error instanceof Error ? error : new Error('Unknown error fetching grow rooms');
    }
  }

  // Strain Management
  async getStrains(): Promise<PlantStrain[]> {
    try {
      const response: AxiosResponse<StrainsResponse> = await this.api.get('/api/strains', { timeout: PLANTS_READ_TIMEOUT_MS });

      if (!response.data.success) {
        throw new Error(response.data.error || 'Failed to fetch strains');
      }

      // The hybrid API has returned both `{ data: { strains } }` and the
      // legacy-compatible top-level `{ strains }` envelope. Normalize both so
      // the Strains tab does not silently render an empty library.
      return response.data.data?.strains || (response.data as any).strains || [];
    } catch (error) {
      getLogger().error('failed_to_fetch_strains', { error: error instanceof Error ? error.message : 'unknown' });
      throw error instanceof Error ? error : new Error('Unknown error fetching strains');
    }
  }

  async getStrain(id: string): Promise<PlantStrain> {
    try {
      const response: AxiosResponse<PlantAPIResponse> = await this.api.get(`/api/strains?id=${encodeURIComponent(id)}`);

      if (!response.data.success) {
        throw new Error(response.data.error || 'Failed to fetch strain');
      }

      return response.data.data;
    } catch (error) {
      getLogger().error('failed_to_fetch_strain', { error: error instanceof Error ? error.message : 'unknown' });
      throw error instanceof Error ? error : new Error('Unknown error fetching strain');
    }
  }

  async createStrain(formData: StrainFormData): Promise<PlantStrain> {
    try {
      const response: AxiosResponse<PlantAPIResponse> = await this.api.post('/api/strains', formData);

      if (!response.data.success) {
        throw new Error(response.data.error || 'Failed to create strain');
      }

      return response.data.data;
    } catch (error) {
      getLogger().error('failed_to_create_strain', { error: error instanceof Error ? error.message : 'unknown' });
      throw error instanceof Error ? error : new Error('Unknown error creating strain');
    }
  }

  async updateStrain(id: string, updates: Partial<PlantStrain>): Promise<PlantStrain> {
    try {
      const response: AxiosResponse<PlantAPIResponse> = await this.api.put('/api/strains', { ...updates, id });

      if (!response.data.success) {
        throw new Error(response.data.error || 'Failed to update strain');
      }

      return response.data.data;
    } catch (error) {
      getLogger().error('failed_to_update_strain', { error: error instanceof Error ? error.message : 'unknown' });
      throw error instanceof Error ? error : new Error('Unknown error updating strain');
    }
  }

  async deleteStrain(id: string): Promise<void> {
    try {
      const response: AxiosResponse<PlantAPIResponse> = await this.api.delete(`/api/strains?id=${encodeURIComponent(id)}`);

      if (!response.data.success) {
        throw new Error(response.data.error || 'Failed to delete strain');
      }
    } catch (error) {
      getLogger().error('failed_to_delete_strain', { error: error instanceof Error ? error.message : 'unknown' });
      throw error instanceof Error ? error : new Error('Unknown error deleting strain');
    }
  }

  // Plant Analysis
  async analyzePlant(plantId: string, image?: File, additionalData?: any): Promise<AnalysisResult> {
    try {
      const formDataPayload = new FormData();

      if (image) {
        formDataPayload.append('image', image);
      }

      if (additionalData) {
        formDataPayload.append('data', JSON.stringify(additionalData));
      }

      const response: AxiosResponse<AnalysisResponse> = await this.api.post(`/api/plants/${plantId}/analyze`, formDataPayload, {
        headers: {
          'Content-Type': 'multipart/form-data',
        },
        timeout: image ? PLANT_ANALYSIS_TIMEOUT_MS : PLANTS_REQUEST_TIMEOUT_MS,
      });

      if (!response.data.success) {
        throw new Error(response.data.error || 'Failed to analyze plant');
      }

      return response.data.data!.result;
    } catch (error) {
      getLogger().error('failed_to_analyze_plant', { error: error instanceof Error ? error.message : 'unknown' });
      throw error instanceof Error ? error : new Error('Unknown error analyzing plant');
    }
  }

  async getPlantAnalyses(plantId: string): Promise<AnalysisResult[]> {
    try {
      const response: AxiosResponse<PlantAPIResponse> = await this.api.get(`/api/plants/${plantId}/analyses`);

      if (!response.data.success) {
        throw new Error(response.data.error || 'Failed to fetch plant analyses');
      }

      return response.data.data || [];
    } catch (error) {
      getLogger().error('failed_to_fetch_plant_analyses', { error: error instanceof Error ? error.message : 'unknown' });
      throw error instanceof Error ? error : new Error('Unknown error fetching plant analyses');
    }
  }

  // Environmental Data
  async getEnvironmentalData(plantId: string, startDate?: string, endDate?: string): Promise<EnvironmentalData[]> {
    try {
      const params = new URLSearchParams();
      if (startDate) params.append('startDate', startDate);
      if (endDate) params.append('endDate', endDate);

      const response: AxiosResponse<PlantAPIResponse> = await this.api.get(`/api/plants/${plantId}/environment?${params}`);

      if (!response.data.success) {
        throw new Error(response.data.error || 'Failed to fetch environmental data');
      }

      return response.data.data || [];
    } catch (error) {
      getLogger().error('failed_to_fetch_environmental_data', { error: error instanceof Error ? error.message : 'unknown' });
      throw error instanceof Error ? error : new Error('Unknown error fetching environmental data');
    }
  }

  async recordEnvironmentalData(plantId: string, data: EnvironmentalData): Promise<EnvironmentalData> {
    try {
      const response: AxiosResponse<PlantAPIResponse> = await this.api.post(`/api/plants/${plantId}/environment`, data);

      if (!response.data.success) {
        throw new Error(response.data.error || 'Failed to record environmental data');
      }

      return response.data.data;
    } catch (error) {
      getLogger().error('failed_to_record_environmental_data', { error: error instanceof Error ? error.message : 'unknown' });
      throw error instanceof Error ? error : new Error('Unknown error recording environmental data');
    }
  }

  // Plant Images
  async uploadPlantImage(plantId: string, file: File, description?: string, type?: string): Promise<PlantImage> {
    try {
      const formDataPayload = new FormData();
      formDataPayload.append('image', file);

      if (description) {
        formDataPayload.append('description', description);
      }

      if (type) {
        formDataPayload.append('type', type);
      }

      const response: AxiosResponse<PlantAPIResponse> = await this.api.post(`/api/plants/${plantId}/images`, formDataPayload, {
        headers: {
          'Content-Type': 'multipart/form-data',
        },
      });

      if (!response.data.success) {
        throw new Error(response.data.error || 'Failed to upload plant image');
      }

      return response.data.data;
    } catch (error) {
      getLogger().error('failed_to_upload_plant_image', { error: error instanceof Error ? error.message : 'unknown' });
      throw error instanceof Error ? error : new Error('Unknown error uploading plant image');
    }
  }

  async deletePlantImage(plantId: string, imageId: string): Promise<void> {
    try {
      const response: AxiosResponse<PlantAPIResponse> = await this.api.delete(`/api/plants/${plantId}/images/${imageId}`);

      if (!response.data.success) {
        throw new Error(response.data.error || 'Failed to delete plant image');
      }
    } catch (error) {
      getLogger().error('failed_to_delete_plant_image', { error: error instanceof Error ? error.message : 'unknown' });
      throw error instanceof Error ? error : new Error('Unknown error deleting plant image');
    }
  }

  async setPrimaryPlantImage(plantId: string, imageId: string): Promise<PlantImage> {
    try {
      const response: AxiosResponse<PlantAPIResponse> = await this.api.put(`/api/plants/${plantId}/images/${imageId}/primary`);

      if (!response.data.success) {
        throw new Error(response.data.error || 'Failed to set primary plant image');
      }

      return response.data.data;
    } catch (error) {
      getLogger().error('failed_to_set_primary_plant_image', { error: error instanceof Error ? error.message : 'unknown' });
      throw error instanceof Error ? error : new Error('Unknown error setting primary plant image');
    }
  }

  // Plant Tasks and Actions
  async getPlantTasks(plantId?: string): Promise<PlantTask[]> {
    try {
      const url = plantId ? `/api/plants/${plantId}/tasks` : '/api/tasks';
      const response: AxiosResponse<PlantAPIResponse> = await this.api.get(url);

      if (!response.data.success) {
        throw new Error(response.data.error || 'Failed to fetch plant tasks');
      }

      const payload = response.data.data;
      return Array.isArray(payload) ? payload : payload?.tasks || [];
    } catch (error) {
      getLogger().error('failed_to_fetch_plant_tasks', { error: error instanceof Error ? error.message : 'unknown' });
      throw error instanceof Error ? error : new Error('Unknown error fetching plant tasks');
    }
  }

  async createPlantTask(task: Omit<PlantTask, 'id' | 'createdAt' | 'updatedAt'>): Promise<PlantTask> {
    try {
      const response: AxiosResponse<PlantAPIResponse> = await this.api.post('/api/tasks', task);

      if (!response.data.success) {
        throw new Error(response.data.error || 'Failed to create plant task');
      }

      return response.data.data;
    } catch (error) {
      getLogger().error('failed_to_create_plant_task', { error: error instanceof Error ? error.message : 'unknown' });
      throw error instanceof Error ? error : new Error('Unknown error creating plant task');
    }
  }

  async updatePlantTask(id: string, updates: Partial<PlantTask>): Promise<PlantTask> {
    try {
      const response: AxiosResponse<PlantAPIResponse> = await this.api.put(`/api/tasks/${id}`, updates);

      if (!response.data.success) {
        throw new Error(response.data.error || 'Failed to update plant task');
      }

      return response.data.data;
    } catch (error) {
      getLogger().error('failed_to_update_plant_task', { error: error instanceof Error ? error.message : 'unknown' });
      throw error instanceof Error ? error : new Error('Unknown error updating plant task');
    }
  }

  async completePlantTask(id: string, notes?: string): Promise<PlantTask> {
    try {
      const response: AxiosResponse<PlantAPIResponse> = await this.api.post(`/api/tasks/${id}/complete`, { notes });

      if (!response.data.success) {
        throw new Error(response.data.error || 'Failed to complete plant task');
      }

      return response.data.data;
    } catch (error) {
      getLogger().error('failed_to_complete_plant_task', { error: error instanceof Error ? error.message : 'unknown' });
      throw error instanceof Error ? error : new Error('Unknown error completing plant task');
    }
  }

  async deletePlantTask(id: string): Promise<void> {
    try {
      const response: AxiosResponse<PlantAPIResponse> = await this.api.delete(`/api/tasks/${id}`);
      if (!response.data.success) {
        throw new Error(response.data.error || 'Failed to delete plant task');
      }
    } catch (error) {
      getLogger().error('failed_to_delete_plant_task', { error: error instanceof Error ? error.message : 'unknown' });
      throw error instanceof Error ? error : new Error('Unknown error deleting plant task');
    }
  }

  // Plant Actions (Watering, Feeding, etc.)
  async getPlantActions(plantId?: string): Promise<PlantAction[]> {
    try {
      const url = plantId ? `/api/plants/${plantId}/actions` : '/api/actions';
      const response: AxiosResponse<PlantAPIResponse> = await this.api.get(url);

      if (!response.data.success) {
        throw new Error(response.data.error || 'Failed to fetch plant actions');
      }

      return response.data.data || [];
    } catch (error) {
      getLogger().error('failed_to_fetch_plant_actions', { error: error instanceof Error ? error.message : 'unknown' });
      throw error instanceof Error ? error : new Error('Unknown error fetching plant actions');
    }
  }

  async recordPlantAction(action: Omit<PlantAction, 'id' | 'createdAt'>): Promise<PlantAction> {
    try {
      const response: AxiosResponse<PlantAPIResponse> = await this.api.post('/api/actions', action);

      if (!response.data.success) {
        throw new Error(response.data.error || 'Failed to record plant action');
      }

      return response.data.data;
    } catch (error) {
      getLogger().error('failed_to_record_plant_action', { error: error instanceof Error ? error.message : 'unknown' });
      throw error instanceof Error ? error : new Error('Unknown error recording plant action');
    }
  }

  // Batch Operations
  async batchUpdatePlants(plantIds: string[], updates: Partial<Plant>): Promise<Plant[]> {
    try {
      const response: AxiosResponse<PlantAPIResponse> = await this.api.post('/api/plants/batch-update', {
        plantIds,
        updates
      });

      if (!response.data.success) {
        throw new Error(response.data.error || 'Failed to batch update plants');
      }

      return response.data.data;
    } catch (error) {
      getLogger().error('failed_to_batch_update_plants', { error: error instanceof Error ? error.message : 'unknown' });
      throw error instanceof Error ? error : new Error('Unknown error batch updating plants');
    }
  }

  async batchDeletePlants(plantIds: string[]): Promise<void> {
    try {
      const response: AxiosResponse<PlantAPIResponse> = await this.api.post('/api/plants/batch-delete', {
        plantIds
      });

      if (!response.data.success) {
        throw new Error(response.data.error || 'Failed to batch delete plants');
      }
    } catch (error) {
      getLogger().error('failed_to_batch_delete_plants', { error: error instanceof Error ? error.message : 'unknown' });
      throw error instanceof Error ? error : new Error('Unknown error batch deleting plants');
    }
  }

  // Export/Import
  async exportPlants(filter?: PlantFilter, format: 'json' | 'csv' | 'xlsx' = 'json'): Promise<Blob> {
    try {
      const response: AxiosResponse<Blob> = await this.api.post('/api/plants/export', {
        filter,
        format
      }, {
        responseType: 'blob'
      });

      return response.data;
    } catch (error) {
      getLogger().error('failed_to_export_plants', { error: error instanceof Error ? error.message : 'unknown' });
      throw error instanceof Error ? error : new Error('Unknown error exporting plants');
    }
  }

  async importPlants(file: File): Promise<{ imported: number; errors: string[] }> {
    try {
      const formDataPayload = new FormData();
      formDataPayload.append('file', file);

      const response: AxiosResponse<PlantAPIResponse> = await this.api.post('/api/plants/import', formDataPayload, {
        headers: {
          'Content-Type': 'multipart/form-data',
        },
      });

      if (!response.data.success) {
        throw new Error(response.data.error || 'Failed to import plants');
      }

      return response.data.data;
    } catch (error) {
      getLogger().error('failed_to_import_plants', { error: error instanceof Error ? error.message : 'unknown' });
      throw error instanceof Error ? error : new Error('Unknown error importing plants');
    }
  }

  // Statistics and Reports
  async getPlantStatistics(filter?: PlantFilter): Promise<any> {
    try {
      const response: AxiosResponse<PlantAPIResponse> = await this.api.post('/api/plants/statistics', filter);

      if (!response.data.success) {
        throw new Error(response.data.error || 'Failed to fetch plant statistics');
      }

      return response.data.data;
    } catch (error) {
      getLogger().error('failed_to_fetch_plant_statistics', { error: error instanceof Error ? error.message : 'unknown' });
      throw error instanceof Error ? error : new Error('Unknown error fetching plant statistics');
    }
  }
}

// Create singleton instance
export const plantsAPI = new PlantsAPIClient();
export default plantsAPI;
