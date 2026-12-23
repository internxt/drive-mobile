import { memo } from 'react';
import { StyleSheet, TouchableHighlight, TouchableOpacity, View } from 'react-native';
import Animated, { interpolate, interpolateColor, useAnimatedStyle } from 'react-native-reanimated';

import { items } from '@internxt/lib';
import { ArrowCircleUp, DotsThree, Link, XCircle } from 'phosphor-react-native';
import prettysize from 'prettysize';
import strings from '../../../../../../assets/lang/strings';
import { FolderIcon, getFileTypeIcon } from '../../../../../helpers';
import ProgressBar from '../../../../AppProgressBar';
import AppText from '../../../../AppText';

import { time } from '@internxt-mobile/services/common/time';
import { useDownloadedThumbnail } from '@internxt-mobile/hooks/drive';
import { DriveListType } from '@internxt-mobile/types/drive/ui';
import { Image } from 'expo-image';
import useGetColor from '../../../../../hooks/useColor';
import { DriveItemStatus } from '../../../../../types/drive/item';
import { DriveItemProps } from '../../../../../types/drive/ui';
import { LONG_PRESS_DELAY_MS } from '../itemPress';
import { SelectionCheckbox, SQUARE_CHECKBOX_SIZE } from '../SelectionCheckbox';
import { useSelectionModeProgress } from '../SelectionModeContext';
import { useSelectionProgress } from '../useSelectionProgress';

const ROW_LEFT_PADDING = 20;
const CHECKBOX_LEFT = 16;
const CHECKBOX_RIGHT_MARGIN = 16;
const CHECKBOX_SLOT_WIDTH = CHECKBOX_LEFT + SQUARE_CHECKBOX_SIZE + CHECKBOX_RIGHT_MARGIN - ROW_LEFT_PADDING;

type DriveListModeItemContentProps = Pick<
  DriveItemProps,
  'type' | 'data' | 'status' | 'progress' | 'subtitle' | 'folderUploadProgress' | 'scannedFileCount'
>;

const DriveListModeItemContent = memo((props: DriveListModeItemContentProps): JSX.Element => {
  const getColor = useGetColor();
  const downloadedThumbnail = useDownloadedThumbnail(props.data);

  const iconSize = 40;
  const IconFile = getFileTypeIcon(props.data.type || '');
  const isFolder = props.data.isFolder;
  const isIdle = props.status === DriveItemStatus.Idle;
  const isUploading = props.status === DriveItemStatus.Uploading;
  const isFolderUploading = isUploading && isFolder && !!props.folderUploadProgress;
  const isFolderScanning = isUploading && isFolder && !props.folderUploadProgress;

  const getUpdatedAt = () => {
    if (props.data.createdAt) {
      return time.getFormattedDate(props.data.createdAt, time.formats.dateAtTime);
    }

    return '';
  };

  const progress = props.progress;

  const renderUploadProgress = () => {
    if (isFolderScanning) {
      return (
        <AppText className="text-xs" style={{ color: getColor('text-primary') }}>
          {props.scannedFileCount
            ? strings.formatString(
                strings.screens.drive.scanningFolderWithCount,
                props.scannedFileCount.toLocaleString(),
              )
            : strings.screens.drive.scanningFolder}
        </AppText>
      );
    }
    if (isFolderUploading) {
      return (
        <View className="flex-row items-center">
          <ArrowCircleUp weight="fill" color={getColor('text-primary')} size={16} />
          <AppText className="ml-1.5 text-xs" style={{ color: getColor('text-primary') }}>
            {`${props.folderUploadProgress!.uploadedFiles} / ${props.folderUploadProgress!.totalFiles}`}
            {props.folderUploadProgress!.failedFiles > 0
              ? `  •  ${props.folderUploadProgress!.failedFiles} failed`
              : ''}
          </AppText>
        </View>
      );
    }
    if (progress === 0) {
      return (
        <AppText className="text-xs" style={{ color: getColor('text-primary') }}>
          {strings.screens.drive.encrypting}
        </AppText>
      );
    }
    return (
      <View className="flex-row items-center">
        <ArrowCircleUp weight="fill" color={getColor('text-primary')} size={16} />
        <AppText className="ml-1.5 text-xs" style={{ color: getColor('text-primary') }}>
          {((progress || 0) * 100).toFixed(0) + '%'}
        </AppText>
        <ProgressBar
          className="flex-grow h-1 ml-1.5"
          progressClassName="h-1"
          totalValue={1}
          currentValue={progress || 0}
        />
      </View>
    );
  };

  const isThumbnailVisible = Boolean(downloadedThumbnail);

  let leadingVisual: JSX.Element;
  if (isFolder) {
    leadingVisual = <FolderIcon width={iconSize} height={iconSize} />;
  } else if (isThumbnailVisible) {
    leadingVisual = (
      <Image
        testID="drive-list-item-thumbnail"
        source={{ uri: downloadedThumbnail?.uri }}
        style={{ width: iconSize, height: iconSize, borderRadius: 6 }}
        contentFit="cover"
      />
    );
  } else {
    leadingVisual = <IconFile width={iconSize} height={iconSize} />;
  }

  return (
    <View className="flex-row flex-1 py-3">
      <View className={`mb-1 mr-4 items-center justify-center ${isUploading ? 'opacity-40' : ''}`}>
        {leadingVisual}
        {props.type === DriveListType.Shared && (
          <View
            className="absolute -bottom-1 -right-2 flex items-center justify-center rounded-full"
            style={{
              width: 20,
              height: 20,
              backgroundColor: getColor('bg-surface'),
            }}
          >
            <View
              className="rounded-full flex items-center justify-center"
              style={{
                width: 16,
                height: 16,
                backgroundColor: getColor('text-primary'),
              }}
            >
              <Link weight="bold" size={10} color={getColor('text-white')} />
            </View>
          </View>
        )}
      </View>

      <View className="flex-1 flex items-start justify-center">
        <AppText
          className={`text-left text-base ${isUploading ? 'opacity-40' : ''}`}
          style={{ color: getColor('text-gray-100') }}
          numberOfLines={1}
          ellipsizeMode={'middle'}
        >
          {items.getItemDisplayName({
            name: props.data.name,
            type: props.data.type,
          })}
        </AppText>

        {isUploading && renderUploadProgress()}

        {isIdle &&
          props.type !== DriveListType.Shared &&
          (props.subtitle ? (
            props.subtitle
          ) : (
            <View className="flex flex-row items-center">
              {!isFolder && (
                <AppText className="text-xs" style={{ color: getColor('text-gray-60') }}>
                  {prettysize(props.data.size || 0)}
                </AppText>
              )}
              {!isFolder && (
                <View
                  className="rounded-full mx-1.5"
                  style={{
                    width: 3,
                    height: 3,
                    backgroundColor: getColor('text-gray-60'),
                  }}
                />
              )}
              <AppText className="text-xs" style={{ color: getColor('text-gray-60') }}>
                {getUpdatedAt()}
              </AppText>
            </View>
          ))}
      </View>
    </View>
  );
});

export const DriveListModeItem = (props: DriveItemProps): JSX.Element => {
  const getColor = useGetColor();

  const isFolder = props.data.isFolder;
  const isUploading = props.status === DriveItemStatus.Uploading;
  const isDownloading = props.status === DriveItemStatus.Downloading;
  const isFolderUploading = isUploading && isFolder && !!props.folderUploadProgress;
  const isFolderScanning = isUploading && isFolder && !props.folderUploadProgress;

  const renderOptionsButton = () => {
    if (props.hideOptionsButton) {
      return null;
    }
    if (isFolderUploading || isFolderScanning) {
      return (
        <TouchableOpacity
          onPress={props.onActionsPress}
          accessibilityRole="button"
          accessibilityLabel={strings.buttons.cancel + ' folder upload'}
          hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
        >
          <View className="px-5 flex-1 items-center justify-center">
            <XCircle weight="bold" size={22} color={getColor('text-primary')} />
          </View>
        </TouchableOpacity>
      );
    }
    return (
      <Animated.View style={optionsButtonAnimatedStyle}>
        <TouchableOpacity
          disabled={isUploading || isDownloading}
          className="flex-1"
          onPress={props.onActionsPress}
          onLongPress={props.onActionsPress}
        >
          <View className={`px-5 flex-1 items-center justify-center ${isUploading ? 'opacity-40' : ''}`}>
            <DotsThree weight="bold" size={22} color={getColor('text-gray-40')} />
          </View>
        </TouchableOpacity>
      </Animated.View>
    );
  };

  const selectionProgress = useSelectionProgress(!!props.isSelected);
  const surfaceColor = getColor('bg-surface');
  const selectedRowColor = getColor('bg-primary-10');
  const rowAnimatedStyle = useAnimatedStyle(() => ({
    backgroundColor: interpolateColor(selectionProgress.value, [0, 1], [surfaceColor, selectedRowColor]),
  }));

  const selectionModeProgress = useSelectionModeProgress();
  const isSelectable = !!props.selectable;
  const checkboxAnimatedStyle = useAnimatedStyle(() => ({
    opacity: selectionModeProgress.value,
    transform: [{ translateX: interpolate(selectionModeProgress.value, [0, 1], [-CHECKBOX_SLOT_WIDTH, 0]) }],
  }));
  const contentAnimatedStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: isSelectable ? selectionModeProgress.value * CHECKBOX_SLOT_WIDTH : 0 }],
  }));
  const optionsButtonAnimatedStyle = useAnimatedStyle(() => ({
    opacity: isSelectable ? 1 - selectionModeProgress.value : 1,
  }));

  return (
    <TouchableHighlight
      disabled={!isFolderUploading && (isUploading || isDownloading)}
      underlayColor={getColor('bg-gray-5')}
      onLongPress={props.onLongPress ?? props.onActionsPress}
      delayLongPress={LONG_PRESS_DELAY_MS}
      onPress={props.onPress}
      style={{ backgroundColor: getColor('bg-surface') }}
    >
      <Animated.View style={[styles.row, rowAnimatedStyle]}>
        {isSelectable && (
          <Animated.View style={[styles.checkbox, checkboxAnimatedStyle]}>
            <SelectionCheckbox checked={!!props.isSelected} shape="square" />
          </Animated.View>
        )}
        <Animated.View style={[styles.content, contentAnimatedStyle]}>
          <DriveListModeItemContent
            type={props.type}
            data={props.data}
            status={props.status}
            progress={props.progress}
            subtitle={props.subtitle}
            folderUploadProgress={props.folderUploadProgress}
            scannedFileCount={props.scannedFileCount}
          />
        </Animated.View>
        {renderOptionsButton()}
      </Animated.View>
    </TouchableHighlight>
  );
};

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    paddingLeft: ROW_LEFT_PADDING,
  },
  checkbox: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    justifyContent: 'center',
    left: CHECKBOX_LEFT,
  },
  content: {
    flex: 1,
    flexDirection: 'row',
  },
});
