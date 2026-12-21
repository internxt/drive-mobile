import { UpdateProfilePayload } from '@internxt/sdk/dist/drive/users/types';
import { SdkManager } from './common/sdk/SdkManager';

class UserService {
  private sdk: SdkManager;

  constructor(sdk: SdkManager) {
    this.sdk = sdk;
  }

  public updateProfile(payload: UpdateProfilePayload) {
    const token = SdkManager.getInstance().getApiSecurity().newToken;
    return this.sdk.usersV2.updateUserProfile(payload, token);
  }

  public async deleteUserAvatar() {
    const token = SdkManager.getInstance().getApiSecurity().newToken;
    await this.sdk.usersV2.deleteUserAvatar(token);
  }

  public async updateUserAvatar(payload: { name: string; uri: string }) {
    const token = SdkManager.getInstance().getApiSecurity().newToken;
    const avatar = { uri: payload.uri, type: 'image/jpeg', name: payload.name } as unknown as Blob;

    return this.sdk.usersV2.updateUserAvatar({ avatar }, token);
  }

  public refreshUser() {
    return this.sdk.usersV2.refreshUser();
  }

  public sendVerificationEmail() {
    const token = SdkManager.getInstance().getApiSecurity().newToken;
    return this.sdk.usersV2.sendVerificationEmail(token);
  }
}

export default new UserService(SdkManager.getInstance());
