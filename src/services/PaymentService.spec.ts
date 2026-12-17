import paymentService from './PaymentService';

const mockGetUserSubscription = jest.fn();

jest.mock('@internxt-mobile/services/common', () => ({
  SdkManager: {
    getInstance: jest.fn(() => ({
      get payments() {
        return { getUserSubscription: mockGetUserSubscription };
      },
    })),
  },
}));

describe('Knowing the plan of the user', () => {
  beforeEach(() => {
    mockGetUserSubscription.mockReset();
  });

  test('when the user has a subscription, then that subscription is returned', async () => {
    mockGetUserSubscription.mockResolvedValue({ type: 'lifetime' });

    await expect(paymentService.getUserSubscription()).resolves.toEqual({ type: 'lifetime' });
  });

  test('when the payments server does not know the user, then the user is on the free plan', async () => {
    mockGetUserSubscription.mockRejectedValue(new Error('User not found'));

    await expect(paymentService.getUserSubscription()).resolves.toEqual({ type: 'free' });
  });

  test('when the payments server fails for another reason, then the error is not hidden', async () => {
    mockGetUserSubscription.mockRejectedValue(new Error('Internal Server Error'));

    await expect(paymentService.getUserSubscription()).rejects.toThrow('Internal Server Error');
  });
});
