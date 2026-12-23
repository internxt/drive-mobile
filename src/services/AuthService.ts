import { logger } from '@internxt-mobile/services/common';
import { auth, TokenStatus } from '@internxt/lib';
import { internxtMobileSDKConfig } from '@internxt/mobile-sdk';
import { TwoFactorAuthQR } from '@internxt/sdk';
import { StorageTypes } from '@internxt/sdk/dist/drive';
import { UserSettings } from '@internxt/sdk/dist/shared/types/userSettings';
import * as bip39 from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english.js';
import EventEmitter from 'events';
import { NetworkCacheModule } from '../../modules/network-cache';
import { decryptText, encryptText, encryptTextWithKey, passToHash } from '../helpers';
import AesUtils from '../helpers/aesUtils';
import { getHeaders } from '../helpers/headers';
import { AsyncStorageKey } from '../types';
import analytics, { AnalyticsEventKey } from './AnalyticsService';
import appService from './AppService';
import asyncStorageService from './AsyncStorageService';
import { SdkManager } from './common/sdk/SdkManager';

enum AuthEventKey {
  Login = 'login',
  Logout = 'logout',
}

export interface AuthCredentials {
  photosToken: string;
  accessToken: string;
  user: UserSettings;
}

class AuthService {
  defaultName = 'My';
  defaultLastname = 'Internxt';
  private readonly eventEmitter: EventEmitter;
  private sdk: SdkManager;

  constructor(sdk: SdkManager) {
    this.eventEmitter = new EventEmitter();
    this.sdk = sdk;
  }

  async init() {
    try {
      const { credentials } = await this.getAuthCredentials();

      SdkManager.init({
        token: credentials.accessToken,
        newToken: credentials.photosToken,
      });
    } catch {
      // Pass
    }
  }

  public async handleWebLogin(params: { mnemonic: string; newToken: string }) {
    try {
      const mnemonic = Buffer.from(params.mnemonic, 'base64').toString('utf-8');
      const newToken = Buffer.from(params.newToken, 'base64').toString('utf-8');

      const isMnemonicValid = bip39.validateMnemonic(mnemonic, wordlist);
      if (!isMnemonicValid) {
        throw new Error('Invalid mnemonic phrase');
      }

      const refreshedLoginData = await this.refreshAuthToken(newToken);

      if (!refreshedLoginData?.token || !refreshedLoginData?.newToken) {
        throw new Error('Unable to refresh auth tokens');
      }

      if (!refreshedLoginData.user) {
        throw new Error('Failed to fetch user data');
      }

      const user: UserSettings = { ...refreshedLoginData.user, mnemonic };

      return {
        user,
        token: refreshedLoginData.token,
        newToken: refreshedLoginData.newToken,
      };
    } catch (error) {
      throw new Error(`Web login failed: ${error instanceof Error ? error.message : 'Unknown error'}`);
    }
  }

  public async signout(reason: 'manual' | 'unauthorized' | 'token_expired'): Promise<void> {
    logger.info(`User logged out - Reason: ${reason}`);
    analytics.track(AnalyticsEventKey.UserLogout);
    await asyncStorageService.clearStorage();
    try {
      await internxtMobileSDKConfig.destroy();
    } catch (error) {
      logger.warn(`Mobile SDK destroy failed on logout: ${error instanceof Error ? error.message : 'Unknown error'}`);
    }
  }

  /**
   * Replaces the account password and re-encrypts the private keys with it.
   *
   * Expects both private keys to be stored as they arrive from the server, encrypted with the
   * password being replaced.
   *
   * @param params.password The password currently in use.
   * @param params.newPassword The password that replaces it.
   * @returns The renewed session tokens and both private keys encrypted with the new password.
   */
  public async doChangePassword(params: {
    password: string;
    newPassword: string;
  }): Promise<{ token: string; newToken: string; encryptedPrivateKeys: { ecc: string; kyber: string } }> {
    const { credentials } = await this.getAuthCredentials();
    const user = await asyncStorageService.getUser();

    if (!credentials) throw new Error('User credentials not found');
    const salt = await this.getSalt(credentials.user.email);

    if (!salt) {
      throw new Error('Internal server error. Please try later.');
    }
    const hashedCurrentPassword = passToHash({ password: params.password, salt }).hash;
    const encCurrentPass = encryptText(hashedCurrentPassword);

    const hashedNewPassword = passToHash({ password: params.newPassword });
    const encNewPass = encryptText(hashedNewPassword.hash);
    const encryptedNewSalt = encryptText(hashedNewPassword.salt);

    const encryptedMnemonic = encryptTextWithKey(credentials.user.mnemonic, params.newPassword);

    const eccPrivateKey = AesUtils.decrypt(user.keys.ecc.privateKey, params.password);
    const encryptedEccPrivateKey = AesUtils.encrypt(eccPrivateKey, params.newPassword);

    const kyberPrivateKey = AesUtils.decrypt(user.keys.kyber.privateKey, params.password);
    const encryptedKyberPrivateKey = AesUtils.encrypt(kyberPrivateKey, params.newPassword);

    const changePasswordResult = await this.sdk.usersV2.changePassword({
      currentEncryptedPassword: encCurrentPass,
      newEncryptedSalt: encryptedNewSalt,
      encryptedMnemonic,
      newEncryptedPassword: encNewPass,
      encryptedPrivateKey: encryptedEccPrivateKey,
      keys: {
        encryptedPrivateKey: encryptedEccPrivateKey,
        encryptedPrivateKyberKey: encryptedKyberPrivateKey,
      },
      encryptVersion: StorageTypes.EncryptionVersion.Aes03,
    });

    return {
      token: changePasswordResult.token,
      newToken: changePasswordResult.newToken,
      encryptedPrivateKeys: {
        ecc: encryptedEccPrivateKey,
        kyber: encryptedKyberPrivateKey,
      },
    };
  }

  public async deleteAccount(token: string): Promise<void> {
    await this.sdk.authV2.sendUserDeactivationEmail(token);
  }

  public async areCredentialsCorrect({ email, password }: { email: string; password: string }) {
    const plainSalt = await this.getSalt(email);
    const newToken = SdkManager.getInstance().getApiSecurity().newToken;

    const { hash: hashedPassword } = passToHash({ password, salt: plainSalt });

    return this.sdk.authV2.areCredentialsCorrect(hashedPassword, newToken) ?? false;
  }

  public generateNew2FA(): Promise<TwoFactorAuthQR> {
    const newToken = SdkManager.getInstance().getApiSecurity().newToken;
    return this.sdk.authV2.generateTwoFactorAuthQR(newToken);
  }

  public async enable2FA(encryptedSalt: string, password: string, backupKey: string, code: string) {
    const salt = decryptText(encryptedSalt);
    const { hash } = passToHash({ password: password, salt });
    const encryptedPassword = encryptText(hash);
    const newToken = SdkManager.getInstance().getApiSecurity().newToken;

    return this.sdk.authV2.storeTwoFactorAuthKey(backupKey, code, encryptedPassword, newToken);
  }

  public getSecurityDetails(email: string) {
    return this.sdk.authV2.securityDetails(email);
  }
  public async is2FAEnabled(email: string): Promise<boolean> {
    const securityDetails = await this.getSecurityDetails(email);
    return securityDetails.tfaEnabled;
  }

  public async disable2FA(encryptedSalt: string, password: string, code: string) {
    const salt = decryptText(encryptedSalt);
    const { hash } = passToHash({ password: password, salt });
    const encryptedPassword = encryptText(hash);
    const newToken = SdkManager.getInstance().getApiSecurity().newToken;

    return this.sdk.authV2.disableTwoFactorAuth(encryptedPassword, code, newToken);
  }

  public addLoginListener(listener: () => void) {
    this.eventEmitter.on(AuthEventKey.Login, listener);
  }

  public removeLoginListener(listener: () => void) {
    this.eventEmitter.removeListener(AuthEventKey.Login, listener);
  }

  public addLogoutListener(listener: () => void) {
    this.eventEmitter.on(AuthEventKey.Logout, listener);
  }

  public removeLogoutListener(listener: () => void) {
    this.eventEmitter.removeListener(AuthEventKey.Logout, listener);
  }

  public emitLoginEvent() {
    this.eventEmitter.emit(AuthEventKey.Login);
  }

  public emitLogoutEvent() {
    this.eventEmitter.emit(AuthEventKey.Logout);
  }

  public isEmailAlreadyInUseError(error: Error) {
    return error.message.includes('is already registered');
  }

  /**
   * Obtains the logged in user and associated tokens
   *
   * @returns {Promise<AuthCredentials>} The user, photosToken and token for the session user
   */
  public async getAuthCredentials(): Promise<{ credentials: AuthCredentials }> {
    const token = await asyncStorageService.getItem(AsyncStorageKey.Token);
    const photosToken = await asyncStorageService.getItem(AsyncStorageKey.PhotosToken);
    const user = await asyncStorageService.getUser();

    if (!user || !token || !photosToken) {
      throw new Error('Some credentials are missing, unable to retrieve auth credentials');
    }
    return {
      credentials: { accessToken: token, photosToken, user },
    };
  }

  /**
   *
   * Verifies if a JWT token is expired or not
   *
   * @param authToken The token to be checked
   * @returns {boolean} If the token has expired or not
   */
  public authTokenHasExpired(authToken: string): boolean {
    const status = auth.validateTokenAndCheckExpiration(authToken);
    return status === TokenStatus.EXPIRED || status === TokenStatus.INVALID;
  }

  /**
   * Checks if token needs refresh
   *
   * @param authToken The token to be checked
   * @returns {boolean} If the token needs to be refreshed
   */
  public tokenNeedsRefresh(authToken: string): boolean {
    const status = auth.validateTokenAndCheckExpiration(authToken);
    return status === TokenStatus.REFRESH_REQUIRED || status === TokenStatus.EXPIRED || status === TokenStatus.INVALID;
  }

  /**
   * Exchange a current token for a new one with
   * extended expiration
   *
   * If the token is expired, an error will be thrown
   *
   * @param currentAuthToken The current auth token, needs to be still valid
   * @param isRetry Internal flag to prevent infinite retry loops
   * @returns A valid set of token and newToken
   */
  public async refreshAuthToken(
    currentAuthToken: string,
    isRetry = false,
  ): Promise<{ newToken: string; token: string; user: UserSettings } | undefined> {
    try {
      const result = await fetch(`${appService.constants.DRIVE_NEW_API_URL}/users/refresh`, {
        method: 'GET',
        headers: await getHeaders(currentAuthToken),
      });
      const body = await result.json();

      const { newToken, token, user } = body;

      if (!result.ok) {
        throw new Error('Tokens no longer valid, should sign out');
      }

      return {
        newToken,
        token,
        user,
      };
    } catch (error) {
      if (!isRetry) {
        try {
          await NetworkCacheModule.clearNetworkCache();
          logger.info('Network cache cleared, retrying refresh token...');
          return await this.refreshAuthToken(currentAuthToken, true);
        } catch (cacheError) {
          logger.error('Failed to clear network cache, skipping retry:', cacheError);
        }
      }
      logger.error('Refresh token failed');
      throw error;
    }
  }

  /**
   * Gets the salt from a given email
   *
   * @param email The email to obtain the salt from
   * @returns The salt obtained and decrypted
   */
  private async getSalt(email: string) {
    const securityDetails = await this.sdk.authV2.securityDetails(email);

    if (!securityDetails) throw new Error('Security details not found');

    const plainSalt = decryptText(securityDetails.encryptedSalt);

    return plainSalt;
  }
}

export default new AuthService(SdkManager.getInstance());
