import { UserSubscription } from '@internxt/sdk/dist/drive/payments/types/types';
import { createAsyncThunk, createSlice, PayloadAction } from '@reduxjs/toolkit';
import asyncStorageService from 'src/services/AsyncStorageService';
import authService from 'src/services/AuthService';
import { logger } from 'src/services/common';
import paymentService from 'src/services/PaymentService';
import { RootState } from 'src/store';
import { AsyncStorageKey } from 'src/types';

const GRANTED_FEATURE_ACCESS_CACHE_TTL_MS = 5 * 60 * 1000;

export interface PaymentsState {
  subscription: UserSubscription;
  photosAccess?: boolean;
  mailAccess?: boolean;
}

const initialState: PaymentsState = {
  subscription: {
    type: 'free',
  },
};

const initializeThunk = createAsyncThunk<void, void, { state: RootState }>(
  'payments/initialize',
  async (_, { dispatch }) => {
    try {
      const { credentials } = await authService.getAuthCredentials();

      if (credentials) {
        dispatch(loadUserSubscriptionThunk());
        dispatch(loadFileLimitsThunk());
        dispatch(loadMailAccessThunk());
      }
    } catch (err) {
      // Pass
    }
  },
);

const loadUserSubscriptionThunk = createAsyncThunk<UserSubscription, void, { state: RootState }>(
  'payments/loadUserSubscription',
  async () => {
    return paymentService.getUserSubscription();
  },
);

type CachedFeatureAccess = { hasAccess?: boolean; cachedAt: number };

const getGrantedAccessCachedAt = async (accessCacheStorageKey: AsyncStorageKey): Promise<number | null> => {
  const storedAccessJson = await asyncStorageService.getItem(accessCacheStorageKey);
  if (!storedAccessJson) {
    return null;
  }

  const cachedAccess = JSON.parse(storedAccessJson) as CachedFeatureAccess;
  return cachedAccess.hasAccess === true ? cachedAccess.cachedAt : null;
};

const saveGrantedAccess = (accessCacheStorageKey: AsyncStorageKey): Promise<void> => {
  const cachedAccess: CachedFeatureAccess = { hasAccess: true, cachedAt: Date.now() };
  return asyncStorageService.saveItem(accessCacheStorageKey, JSON.stringify(cachedAccess));
};

const removeGrantedAccess = (accessCacheStorageKey: AsyncStorageKey): Promise<void> => {
  return asyncStorageService.deleteItem(accessCacheStorageKey);
};

/**
 * Returns whether the account has the feature, asking the server unless access was granted recently.
 * When the server cannot be reached, returns the last granted access, or `null` when there is none.
 *
 * @param fetchFeatureAccess - Resolves to `null` when the server cannot be reached.
 */
const resolveFeatureAccessWithCache = async (
  accessCacheStorageKey: AsyncStorageKey,
  fetchFeatureAccess: () => Promise<boolean | null>,
): Promise<boolean | null> => {
  const grantedAccessCachedAt = await getGrantedAccessCachedAt(accessCacheStorageKey);
  const wasAccessGranted = grantedAccessCachedAt !== null;
  const isGrantedAccessStillFresh =
    wasAccessGranted && Date.now() - grantedAccessCachedAt < GRANTED_FEATURE_ACCESS_CACHE_TTL_MS;

  if (isGrantedAccessStillFresh) {
    return true;
  }

  const hasAccessFromServer = await fetchFeatureAccess();
  const couldNotReachServer = hasAccessFromServer === null;

  if (couldNotReachServer) {
    const cachedAccessDescription = wasAccessGranted
      ? `granted at ${new Date(grantedAccessCachedAt).toISOString()}`
      : 'none';
    logger.info(
      `[FeatureAccess] ${accessCacheStorageKey}: server not reachable, using cached access: ${cachedAccessDescription}`,
    );
    return wasAccessGranted ? true : null;
  }

  logger.info(`[FeatureAccess] ${accessCacheStorageKey}: server answered hasAccess=${hasAccessFromServer}`);
  if (hasAccessFromServer) {
    await saveGrantedAccess(accessCacheStorageKey);
  } else {
    await removeGrantedAccess(accessCacheStorageKey);
  }

  return hasAccessFromServer;
};

const loadFileLimitsThunk = createAsyncThunk<{ photosAccess: boolean } | null, void, { state: RootState }>(
  'payments/loadFileLimits',
  async () => {
    const photosAccess = await resolveFeatureAccessWithCache(AsyncStorageKey.PhotosAccessCache, async () => {
      const limits = await paymentService.getFileLimits();
      return limits ? limits.photosAccess : null;
    });
    return photosAccess === null ? null : { photosAccess };
  },
);

const loadMailAccessThunk = createAsyncThunk<boolean | null, void, { state: RootState }>(
  'payments/loadMailAccess',
  async () => {
    return resolveFeatureAccessWithCache(AsyncStorageKey.MailAccessCache, () => paymentService.getMailAccess());
  },
);

export const paymentsSlice = createSlice({
  name: 'payments',
  initialState,
  reducers: {
    setPhotosAccess: (state, action: PayloadAction<boolean>) => {
      state.photosAccess = action.payload;
    },
  },
  extraReducers(builder) {
    builder.addCase(loadUserSubscriptionThunk.fulfilled, (state, action) => {
      state.subscription = action.payload;
    });

    builder.addCase(loadFileLimitsThunk.fulfilled, (state, action) => {
      if (action.payload) {
        state.photosAccess = action.payload.photosAccess;
      }
    });

    builder.addCase(loadMailAccessThunk.fulfilled, (state, action) => {
      if (action.payload !== null) {
        state.mailAccess = action.payload;
      }
    });
  },
});

export const paymentsActions = paymentsSlice.actions;

export const paymentsSelectors = {
  hasPhotosAccess: (state: RootState) => state.payments.photosAccess ?? false,
  hasMailAccess: (state: RootState) => state.payments.mailAccess ?? false,
};

export const paymentsThunks = {
  initializeThunk,
  loadUserSubscriptionThunk,
  loadFileLimitsThunk,
  loadMailAccessThunk,
};

export default paymentsSlice.reducer;
