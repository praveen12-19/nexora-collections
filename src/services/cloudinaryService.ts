import { supabase, isSupabaseConfigured } from './supabase';
import { validateImageFile } from '../utils/cloudinary';

export interface CloudinaryUploadResponse {
  secure_url: string;
  public_id: string;
  width: number;
  height: number;
  format: string;
}

export const cloudinaryService = {
  /**
   * Upload an image file securely to Cloudinary.
   * Uses signed upload via Supabase Edge Function 'cloudinary-signature'.
   * Only the verified single administrator can request signatures.
   */
  async uploadImage(file: File): Promise<string> {
    const validation = validateImageFile(file);
    if (!validation.valid) {
      throw new Error(validation.error || 'Invalid file');
    }

    // 1. Signed upload via Edge Function (requires verified admin session)
    if (isSupabaseConfigured()) {
      try {
        const { data: signData, error: signError } = await supabase.functions.invoke(
          'cloudinary-signature',
          { body: {} }
        );

        if (signError) {
          // If the server rejected authorization, strictly halt upload
          if (signError.status === 401 || signError.status === 403) {
            throw new Error('Access denied: Administrator privileges required to upload product images.');
          }
          console.warn('Cloudinary signature function warning:', signError.message);
        } else if (signData?.signature) {
          const formData = new FormData();
          formData.append('file', file);
          formData.append('api_key', signData.apiKey);
          formData.append('timestamp', signData.timestamp.toString());
          formData.append('signature', signData.signature);
          formData.append('folder', signData.folder || 'nexora_products');

          const uploadRes = await fetch(
            `https://api.cloudinary.com/v1_1/${signData.cloudName}/image/upload`,
            {
              method: 'POST',
              body: formData,
            }
          );

          if (!uploadRes.ok) {
            const errJson = await uploadRes.json().catch(() => ({}));
            throw new Error(errJson.error?.message || 'Cloudinary upload failed');
          }

          const resData: CloudinaryUploadResponse = await uploadRes.json();
          return resData.secure_url;
        }
      } catch (err: any) {
        if (err.message && err.message.includes('Administrator privileges required')) {
          throw err;
        }
        console.warn('Signed upload failed or function not reachable, using local fallback:', err);
      }
    }

    // 2. Safe local Data URL fallback for offline testing / sandbox preview
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        resolve(reader.result as string);
      };
      reader.onerror = () => {
        reject(new Error('Failed to read image file'));
      };
      reader.readAsDataURL(file);
    });
  },

  /**
   * Upload multiple images in parallel.
   */
  async uploadMultipleImages(files: File[]): Promise<string[]> {
    return Promise.all(files.map((file) => this.uploadImage(file)));
  },
};
