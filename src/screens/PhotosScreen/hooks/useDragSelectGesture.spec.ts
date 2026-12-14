import { renderHook } from '@testing-library/react-native';
import { Animated } from 'react-native';
import { useDragSelectGesture } from './useDragSelectGesture';

jest.mock('react-native-gesture-handler', () => {
  const makeChain = (): any => new Proxy(() => undefined, { get: () => makeChain, apply: () => makeChain() });
  return { Gesture: { Pan: makeChain } };
});

const FADE_RANGE_START = -60;
const FADE_RANGE_END = 24;
const OFFSET_FAR_BELOW_HEADER = 500;
const OFFSET_NEXT_FAR_BELOW_HEADER = 900;
const OFFSET_INSIDE_HEADER_AREA = 10;

const makeScrollEvent = (offsetY: number) => ({ nativeEvent: { contentOffset: { y: offsetY } } });

const renderGestureHook = () => {
  const scrollY = new Animated.Value(0);
  const { result } = renderHook(() =>
    useDragSelectGesture({
      isSelectMode: false,
      photos: [],
      scrollY,
      fadeRangeStart: FADE_RANGE_START,
      fadeRangeEnd: FADE_RANGE_END,
      flashListRef: { current: null },
      headerHeight: 0,
      numColumns: 3,
    }),
  );
  return { scrollY, onScroll: result.current.onScroll, scrollOffsetRef: result.current.scrollOffsetRef };
};

describe('useDragSelectGesture scroll handling', () => {
  test('when the list scrolls far below the header area, then the header fade value is not updated on every scroll event', () => {
    const { scrollY, onScroll, scrollOffsetRef } = renderGestureHook();

    onScroll(makeScrollEvent(OFFSET_FAR_BELOW_HEADER));
    onScroll(makeScrollEvent(OFFSET_NEXT_FAR_BELOW_HEADER));

    expect(scrollOffsetRef.current).toBe(OFFSET_NEXT_FAR_BELOW_HEADER);
    expect((scrollY as any).__getValue()).toBe(OFFSET_FAR_BELOW_HEADER);
  });

  test('when the list scrolls back into the header area, then the header fade value follows the scroll', () => {
    const { scrollY, onScroll } = renderGestureHook();

    onScroll(makeScrollEvent(OFFSET_FAR_BELOW_HEADER));
    onScroll(makeScrollEvent(OFFSET_NEXT_FAR_BELOW_HEADER));
    onScroll(makeScrollEvent(OFFSET_INSIDE_HEADER_AREA));

    expect((scrollY as any).__getValue()).toBe(OFFSET_INSIDE_HEADER_AREA);
  });
});
