import { SdkManager } from '@internxt-mobile/services/common';
import { UserSubscription, UserType } from '@internxt/sdk/dist/drive/payments/types/types';
import { Service } from '@internxt/sdk/dist/drive/payments/types/tiers';

class PaymentService {
  private sdk: SdkManager;
  constructor(sdkManager: SdkManager) {
    this.sdk = sdkManager;
  }

  async getFileLimits(): Promise<{ photosAccess: boolean } | null> {
    try {
      const limits = (await this.sdk.storageV2.getFileVersionLimits()) as { photosAccess?: boolean };
      return { photosAccess: limits.photosAccess ?? false };
    } catch (error) {
      this.catchUserNotFoundError(error as Error);
      return null;
    }
  }

  async getMailAccess(): Promise<boolean | null> {
    try {
      const tier = await this.sdk.payments.getUserTier();
      return tier.featuresPerService[Service.Mail]?.enabled ?? false;
    } catch (error) {
      this.catchUserNotFoundError(error as Error);
      return null;
    }
  }

  async getUserSubscription(): Promise<UserSubscription> {
    try {
      return await this.sdk.payments.getUserSubscription(UserType.Individual);
    } catch (error) {
      this.catchUserNotFoundError(error as Error);
    }
    return { type: 'free' };
  }

  private catchUserNotFoundError(error: Error) {
    // The SDK throws this as an error when server sends a 404
    if (error && error.message !== 'User not found') {
      throw error;
    }
  }
}

export default new PaymentService(SdkManager.getInstance());
