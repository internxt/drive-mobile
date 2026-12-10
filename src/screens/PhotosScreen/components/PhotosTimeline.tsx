import { FlashList, FlashListRef, ListRenderItem } from '@shopify/flash-list';
import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { Animated, LayoutChangeEvent, Platform, StyleSheet, View, ViewStyle } from 'react-native';
import { GestureDetector } from 'react-native-gesture-handler';
import { useAnimatedRef } from 'react-native-reanimated';
import { useDragSelectGesture } from '../hooks/useDragSelectGesture';
import { MeasuredTimelineContent, usePhotosScrubber } from '../hooks/usePhotosScrubber';
import { PhotoBackupState, PhotoDateGroup, TimelinePhotoItem } from '../types';
import {
  GroupBoundary,
  buildFlatTimeline,
  findGroupForIndex,
  getGroupSyncStatus,
  GroupSyncStatusInputs,
  getWithheldPhotoPositions,
  withholdPhotosInsertedAbove,
  WithheldPhotoPositions,
} from '../utils/photoTimelineGroups';
import PhotosGroupHeader, { GroupSyncStatus } from './GroupHeader/PhotosGroupHeader';
import PhotoItem from './PhotoItem';
import PhotosEmptyState from './PhotosEmptyState';
import PhotosPlaceholderBackdrop from './PhotosPlaceholderBackdrop';
import PhotosScrubber from './PhotosScrubber';

export interface PhotosTimelineHandle {
  scrollToAssetId: (id: string) => void;
  scrollToTop: () => void;
}

export type TimelineDateGroup = { group: PhotoDateGroup };

const resolveOverlaySyncStatus = ({
  isSelectMode,
  selectedCount,
  isAtListTop,
  currentSyncStatus,
  totalAssetsCount,
}: {
  isSelectMode: boolean;
  selectedCount: number;
  isAtListTop: boolean;
  currentSyncStatus: GroupSyncStatus;
  totalAssetsCount: number;
}): GroupSyncStatus => {
  if (isSelectMode) {
    return { type: 'selection', count: selectedCount };
  }

  if (isAtListTop && currentSyncStatus.type === 'count') {
    return { type: 'count', count: totalAssetsCount };
  }

  return currentSyncStatus;
};

const SKELETON_GROUP: TimelineDateGroup = {
  group: {
    id: '__skeleton__',
    label: '',
    photos: Array.from({ length: 12 }, (_, i) => ({
      id: `__skeleton_${i}__`,
      type: 'local' as const,
      createdAt: 0,
      modificationTime: 0,
      backupState: 'loading' as PhotoBackupState,
      mediaType: 'photo' as const,
    })),
  },
};
const SKELETON_PHOTO_IDS = new Set(SKELETON_GROUP.group.photos.map((photo) => photo.id));

const NUM_COLUMNS = 3;
const HEADER_HEIGHT = 64;
const HEADER_FADE_SCROLL_DISTANCE = 24;
const FLOATING_HEADER_MIN_OPACITY = 0.02;
const PULL_TO_REFRESH_FADE_START = -10;
const PULL_TO_REFRESH_FADE_END = -60;
const LIST_PADDING_BOTTOM = 80;
const PHOTO_CELL_GAP = 2;
const PHOTO_CELL_PADDING = PHOTO_CELL_GAP / 2;

// Hoisted so the FlashList does not see a new object identity on every render.
const VIEWABILITY_CONFIG = { itemVisiblePercentThreshold: 10 };
const CONTENT_STYLE_EMPTY = { paddingBottom: LIST_PADDING_BOTTOM, flexGrow: 1 };
const CONTENT_STYLE = { paddingTop: HEADER_HEIGHT, paddingBottom: LIST_PADDING_BOTTOM };
const CONTENT_STYLE_REFRESHING = { paddingTop: 0, paddingBottom: LIST_PADDING_BOTTOM };

interface PhotosTimelineProps {
  assetsGroupsByDate: TimelineDateGroup[];
  syncStatusInputs: GroupSyncStatusInputs;
  isLoading?: boolean;
  onPhotoPress?: (id: string) => void;
  onPhotoLongPress?: (id: string) => void;
  isSelectMode?: boolean;
  selectedIds?: Set<string>;
  ListHeaderComponent?: React.ReactElement;
  onEndReached?: () => void;
  refreshing?: boolean;
  onRefresh?: () => void;
  onPausePress?: () => void;
  onResumePress?: () => void;
  onRetryPress?: () => void;
  onDragBegin?: (index: number, displayedPhotos: TimelinePhotoItem[]) => void;
  onDragUpdate?: (index: number, displayedPhotos: TimelinePhotoItem[]) => void;
  onDragEnd?: () => void;
}

const keyExtractor = (item: TimelinePhotoItem) => item.id;

const PhotosTimeline = forwardRef<PhotosTimelineHandle, PhotosTimelineProps>(
  (
    {
      assetsGroupsByDate,
      syncStatusInputs,
      isLoading,
      onPhotoPress,
      onPhotoLongPress,
      isSelectMode,
      selectedIds,
      ListHeaderComponent,
      onEndReached,
      refreshing,
      onRefresh,
      onPausePress,
      onResumePress,
      onRetryPress,
      onDragBegin,
      onDragUpdate,
      onDragEnd,
    },
    ref,
  ) => {
    const [isAtListTop, setIsAtListTop] = useState(true);
    const displayedPhotoIdsRef = useRef<Set<string>>(new Set());
    const firstVisiblePhotoIdRef = useRef<string | undefined>(undefined);
    const withheldPhotoPositionsRef = useRef<WithheldPhotoPositions | null>(null);
    const [withheldReleaseCount, setWithheldReleaseCount] = useState(0);

    // Inserting above the first visible photo moves every visible photo, so new photos there wait
    // until they scroll into view or the list is back at the top.
    const displayedGroups = useMemo(() => {
      withheldPhotoPositionsRef.current = null;
      const firstVisiblePhotoId = firstVisiblePhotoIdRef.current;
      if (isAtListTop || firstVisiblePhotoId === undefined) {
        return assetsGroupsByDate;
      }
      const withholdParams = {
        groups: assetsGroupsByDate,
        displayedPhotoIds: displayedPhotoIdsRef.current,
        firstVisiblePhotoId,
      };
      const keptGroups = withholdPhotosInsertedAbove(withholdParams);
      if (keptGroups !== assetsGroupsByDate) {
        withheldPhotoPositionsRef.current = getWithheldPhotoPositions(withholdParams);
      }
      return keptGroups;
    }, [assetsGroupsByDate, isAtListTop, withheldReleaseCount]);

    const { photos, boundaries } = useMemo(() => {
      const effectiveGroups = isLoading ? [...displayedGroups, SKELETON_GROUP] : displayedGroups;
      return buildFlatTimeline(effectiveGroups);
    }, [displayedGroups, isLoading]);

    useEffect(() => {
      displayedPhotoIdsRef.current = new Set(photos.map((photo) => photo.id));
    }, [photos]);

    const [topGroupId, setTopGroupId] = useState<string | undefined>(() => boundaries[0]?.id);

    const totalAssetsCount = useMemo(
      () => assetsGroupsByDate.reduce((sum, { group }) => sum + group.photos.length, 0),
      [assetsGroupsByDate],
    );

    const flashListRef = useRef<FlashListRef<TimelinePhotoItem> | null>(null);
    const listAnimatedRef = useAnimatedRef<FlashListRef<TimelinePhotoItem>>();
    const setListRef = useCallback(
      (list: FlashListRef<TimelinePhotoItem> | null) => {
        flashListRef.current = list;
        listAnimatedRef(list);
      },
      [listAnimatedRef],
    );
    const boundariesRef = useRef<GroupBoundary[]>(boundaries);
    boundariesRef.current = boundaries;

    const [containerSize, setContainerSize] = useState({ width: 0, height: 0 });
    const [listHeaderHeight, setListHeaderHeight] = useState(0);

    const onListHeaderLayout = useCallback(
      (layoutEvent: LayoutChangeEvent) => setListHeaderHeight(layoutEvent.nativeEvent.layout.height),
      [],
    );

    useEffect(() => {
      if (!ListHeaderComponent) {
        setListHeaderHeight(0);
      }
    }, [ListHeaderComponent]);

    const isIosRefreshing = Platform.OS === 'ios' && !!refreshing;
    const contentTopInset = (isIosRefreshing ? 0 : HEADER_HEIGHT) + listHeaderHeight;

    const scrollY = useRef(new Animated.Value(0)).current;
    // UIKit drops touches below alpha 0.01, so use FLOATING_HEADER_MIN_OPACITY as the floor so
    // pause/resume buttons are always touchable even when the floating layer is nearly invisible
    // at scroll=0.
    const floatingOpacity = scrollY.interpolate({
      inputRange: [0, HEADER_FADE_SCROLL_DISTANCE],
      outputRange: [FLOATING_HEADER_MIN_OPACITY, 1],
      extrapolate: 'clamp',
    });
    const solidOpacity = scrollY.interpolate({
      inputRange: [PULL_TO_REFRESH_FADE_END, PULL_TO_REFRESH_FADE_START, 0, HEADER_FADE_SCROLL_DISTANCE],
      outputRange: [0, 1, 1, 0],
      extrapolate: 'clamp',
    });

    const { gesture, onContainerLayout, onScroll, scrollOffsetRef } = useDragSelectGesture({
      isSelectMode: !!isSelectMode,
      photos,
      scrollY,
      fadeRangeStart: PULL_TO_REFRESH_FADE_END,
      fadeRangeEnd: HEADER_FADE_SCROLL_DISTANCE,
      flashListRef,
      headerHeight: HEADER_HEIGHT,
      numColumns: NUM_COLUMNS,
      onDragBegin,
      onDragUpdate,
      onDragEnd,
    });

    const [measuredContent, setMeasuredContent] = useState<MeasuredTimelineContent>({ height: 0, itemCount: 0 });
    const photoCountRef = useRef(photos.length);
    photoCountRef.current = photos.length;

    const onContentSizeChange = useCallback((_width: number, height: number) => {
      const itemCount = photoCountRef.current;
      setMeasuredContent((previous) =>
        previous.height === height && previous.itemCount === itemCount ? previous : { height, itemCount },
      );
    }, []);

    const scrubber = usePhotosScrubber({
      listRef: listAnimatedRef,
      boundaries,
      itemCount: photos.length,
      measuredContent,
      contentTopInset,
      containerHeight: containerSize.height,
      numColumns: NUM_COLUMNS,
      listPaddingBottom: LIST_PADDING_BOTTOM,
      isEnabled: !isSelectMode,
    });

    const onContainerLayoutMerged = useCallback(
      (layoutEvent: LayoutChangeEvent) => {
        onContainerLayout(layoutEvent);
        const { width, height } = layoutEvent.nativeEvent.layout;
        setContainerSize({ width, height });
      },
      [onContainerLayout],
    );

    const extraData = useMemo(
      () => ({ isSelectMode, selectedIds, onPausePress, onResumePress, onRetryPress }),
      [isSelectMode, selectedIds, onPausePress, onResumePress, onRetryPress],
    );

    const idToIndex = useMemo(() => {
      const map = new Map<string, number>();
      photos.forEach((photo, index) => map.set(photo.id, index));
      return map;
    }, [photos]);

    useImperativeHandle(
      ref,
      () => ({
        scrollToAssetId: (id: string) => {
          const index = idToIndex.get(id);
          if (index === undefined) {
            return;
          }
          flashListRef.current?.scrollToIndex({ index, animated: false, viewPosition: 0.3 });
        },
        scrollToTop: () => {
          flashListRef.current?.scrollToOffset({ offset: 0, animated: false });
        },
      }),
      [idToIndex],
    );

    const onViewableItemsChanged = useCallback(
      ({ viewableItems }: { viewableItems: Array<{ index: number | null; item: TimelinePhotoItem }> }) => {
        if (viewableItems.length === 0) {
          return;
        }
        const firstVisiblePhoto = viewableItems.find(({ item }) => !SKELETON_PHOTO_IDS.has(item.id));
        if (firstVisiblePhoto) {
          firstVisiblePhotoIdRef.current = firstVisiblePhoto.item.id;
        }
        const withheldPositions = withheldPhotoPositionsRef.current;
        const firstVisiblePosition =
          firstVisiblePhoto && withheldPositions?.positionById.get(firstVisiblePhoto.item.id);
        if (
          withheldPositions &&
          firstVisiblePosition !== undefined &&
          firstVisiblePosition < withheldPositions.lastWithheldPosition
        ) {
          withheldPhotoPositionsRef.current = null;
          setWithheldReleaseCount((count) => count + 1);
        }
        const topIndex = viewableItems[0].index ?? 0;
        setIsAtListTop((prev) => (prev === (topIndex === 0) ? prev : topIndex === 0));
        const group = findGroupForIndex(boundariesRef.current, topIndex);
        if (group) {
          setTopGroupId((prev) => (prev === group.id ? prev : group.id));
        }
      },
      [],
    );

    const renderItem: ListRenderItem<TimelinePhotoItem> = useCallback(
      ({ item }) => (
        <View className="flex-1" style={{ aspectRatio: 1, padding: PHOTO_CELL_PADDING }}>
          <PhotoItem
            item={item}
            isSelectMode={isSelectMode}
            isSelected={selectedIds?.has(item.id)}
            onPress={onPhotoPress}
            onLongPress={onPhotoLongPress}
          />
        </View>
      ),
      [isSelectMode, selectedIds, onPhotoPress, onPhotoLongPress],
    );

    const wasIosRefreshingRef = useRef(isIosRefreshing);
    useEffect(() => {
      if (wasIosRefreshingRef.current && !isIosRefreshing) {
        flashListRef.current?.scrollToOffset({
          offset: scrollOffsetRef.current,
          animated: false,
        });
      }
      wasIosRefreshingRef.current = isIosRefreshing;
    }, [isIosRefreshing]);

    const isEmpty = !isLoading && assetsGroupsByDate.length === 0;

    const currentBoundary = useMemo(
      () =>
        isAtListTop ? boundaries[0] : (boundaries.find((boundary) => boundary.id === topGroupId) ?? boundaries[0]),
      [boundaries, topGroupId, isAtListTop],
    );

    const overlaySyncStatus = useMemo(
      () =>
        resolveOverlaySyncStatus({
          isSelectMode: !!isSelectMode,
          selectedCount: selectedIds?.size ?? 0,
          isAtListTop,
          currentSyncStatus: currentBoundary
            ? getGroupSyncStatus({ group: currentBoundary.group, ...syncStatusInputs })
            : { type: 'none' },
          totalAssetsCount,
        }),
      [isSelectMode, selectedIds, isAtListTop, currentBoundary, syncStatusInputs, totalAssetsCount],
    );

    let contentContainerStyle: ViewStyle = CONTENT_STYLE;
    if (isEmpty) {
      contentContainerStyle = CONTENT_STYLE_EMPTY;
    } else if (isIosRefreshing) {
      contentContainerStyle = CONTENT_STYLE_REFRESHING;
    }

    const measuredListHeader = ListHeaderComponent ? (
      <View onLayout={onListHeaderLayout}>{ListHeaderComponent}</View>
    ) : undefined;

    return (
      <GestureDetector gesture={gesture}>
        <View className="flex-1" onLayout={onContainerLayoutMerged}>
          {!isEmpty && (
            <PhotosPlaceholderBackdrop
              scrollOffset={scrubber.drag.scrollOffset}
              contentTopInset={contentTopInset}
              measuredRowHeight={scrubber.rowHeight}
              rowCount={Math.ceil(photos.length / NUM_COLUMNS)}
              numColumns={NUM_COLUMNS}
              cellPadding={PHOTO_CELL_PADDING}
              viewportWidth={containerSize.width}
              viewportHeight={containerSize.height}
            />
          )}
          <FlashList
            ref={setListRef}
            data={photos}
            renderItem={renderItem}
            keyExtractor={keyExtractor}
            numColumns={NUM_COLUMNS}
            extraData={extraData}
            ListHeaderComponent={measuredListHeader}
            ListEmptyComponent={isEmpty ? <PhotosEmptyState /> : undefined}
            contentContainerStyle={contentContainerStyle}
            showsVerticalScrollIndicator={false}
            onEndReached={onEndReached}
            onEndReachedThreshold={0.5}
            refreshing={refreshing}
            onRefresh={onRefresh}
            onViewableItemsChanged={onViewableItemsChanged}
            viewabilityConfig={VIEWABILITY_CONFIG}
            onScroll={onScroll}
            onContentSizeChange={onContentSizeChange}
            scrollEventThrottle={16}
            progressViewOffset={Platform.OS === 'android' ? HEADER_HEIGHT : 0}
            maintainVisibleContentPosition={{ disabled: true }}
            drawDistance={500}
          />

          {!isEmpty && currentBoundary && (
            <>
              <Animated.View
                pointerEvents="none"
                style={[styles.headerOverlay, { opacity: isIosRefreshing ? 0 : solidOpacity }]}
              >
                <PhotosGroupHeader label={currentBoundary.label} syncStatus={overlaySyncStatus} isSticky={false} />
              </Animated.View>
              <Animated.View style={[styles.headerOverlay, { opacity: floatingOpacity }]}>
                <PhotosGroupHeader
                  label={currentBoundary.label}
                  syncStatus={overlaySyncStatus}
                  isSticky
                  onPausePress={onPausePress}
                  onResumePress={onResumePress}
                  onRetryPress={onRetryPress}
                />
              </Animated.View>
            </>
          )}

          {!isEmpty && <PhotosScrubber scrubber={scrubber} />}
        </View>
      </GestureDetector>
    );
  },
);

const styles = StyleSheet.create({
  headerOverlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    zIndex: 10,
  },
});

export default PhotosTimeline;
