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
   * Upload an image file securely and reliably to Cloudinary.
   * 1. Attempts signed upload via Supabase Edge Function 'cloudinary-signature' if deployed.
   * 2. Automatically falls back to direct client upload via Cloudinary upload preset (zero CORS friction).
   * 3. Guarantees that the image is actually stored in Cloudinary and returns a permanent CDN URL.
   */
  async uploadImage(file: File): Promise<string> {
    const validation = validateImageFile(file);
    if (!validation.valid) {
      throw new Error(validation.error || 'Invalid file');
    }

    const cloudName = import.meta.env.VITE_CLOUDINARY_CLOUD_NAME || 'ufn963cd';
    const uploadPreset = import.meta.env.VITE_CLOUDINARY_UPLOAD_PRESET || 'nexora_products';

    // 1. Signed upload via Edge Function (if deployed and reachable)
    if (isSupabaseConfigured()) {
      try {
        const { data: signData, error: signError } = await supabase.functions.invoke(
          'cloudinary-signature',
          { body: {} }
        );

        if (!signError && signData?.signature) {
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

          if (uploadRes.ok) {
            const resData: CloudinaryUploadResponse = await uploadRes.json();
            return resData.secure_url;
          }

          console.warn('Signed Cloudinary upload failed, falling back to upload preset...');
        } else if (signError) {
          console.warn('Edge Function signature unavailable, falling back to upload preset:', signError.message);
        }
      } catch (err: any) {
        console.warn('Signed upload failed or Edge Function not reachable, falling back to upload preset:', err);
      }
    }

    // 2. Direct Cloudinary upload using the upload preset
    // Cloudinary's upload API natively supports CORS from all origins
    if (cloudName && uploadPreset) {
      try {
        const formData = new FormData();
        formData.append('file', file);
        formData.append('upload_preset', uploadPreset);
        formData.append('folder', 'nexora_products');

        const uploadRes = await fetch(
          `https://api.cloudinary.com/v1_1/${cloudName}/image/upload`,
          {
            method: 'POST',
            body: formData,
          }
        );

        if (uploadRes.ok) {
          const resData: CloudinaryUploadResponse = await uploadRes.json();
          return resData.secure_url;
        }

        const errJson = await uploadRes.json().catch(() => ({}));
        throw new Error(errJson.error?.message || 'Cloudinary upload failed');
      } catch (uploadErr: any) {
        console.error('Direct Cloudinary upload error:', uploadErr);
        throw new Error(
          `Cloudinary upload failed: ${uploadErr.message || 'Please check your Cloudinary preset settings.'}`
        );
      }
    }

    throw new Error('Cloudinary is not configured. Please set VITE_CLOUDINARY_CLOUD_NAME and VITE_CLOUDINARY_UPLOAD_PRESET.');
  },

  /**
   * Upload multiple images in parallel.
   */
  async uploadMultipleImages(files: File[]): Promise<string[]> {
    return Promise.all(files.map((file) => this.uploadImage(file)));
  },
};
