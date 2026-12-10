import { DriveItemData } from '@internxt-mobile/types/drive/item';
import { render } from '@testing-library/react-native';
import { useEffect } from 'react';
import { FlatList, Text } from 'react-native';
import { DrivePreviewPager } from './DrivePreviewPager';

jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({
  __esModule: true,
  default: () => ({ width: 400, height: 800, scale: 1, fontScale: 1 }),
}));

const mountedPages = jest.fn();

const PageProbe = ({ name }: { name: string }) => {
  useEffect(() => {
    mountedPages(name);
  }, []);
  return <Text>{name}</Text>;
};

const aFile = (uuid: string) => ({ uuid, name: uuid }) as DriveItemData;
const first = aFile('first');
const second = aFile('second');
const third = aFile('third');

const renderPager = (previewFiles: DriveItemData[], activeIndex: number, removalCount: number) => (
  <DrivePreviewPager
    previewFiles={previewFiles}
    activeIndex={activeIndex}
    removalCount={removalCount}
    scrollEnabled
    renderPreviewPage={(driveFile) => <PageProbe name={driveFile.uuid} />}
    onActiveIndexChange={jest.fn()}
  />
);

describe('Drive preview pager', () => {
  let scrollToIndexSpy: jest.SpyInstance;

  beforeEach(() => {
    jest.clearAllMocks();
    scrollToIndexSpy = jest.spyOn(FlatList.prototype, 'scrollToIndex').mockImplementation(() => undefined);
  });

  afterEach(() => {
    scrollToIndexSpy.mockRestore();
  });

  test('when the preview opens, then the list is not scrolled by a removal', () => {
    render(renderPager([first, second, third], 1, 0));

    expect(scrollToIndexSpy).not.toHaveBeenCalled();
  });

  test('when a file is removed, then the list moves to the page being viewed', () => {
    const { rerender } = render(renderPager([first, second, third], 1, 0));

    rerender(renderPager([first, third], 1, 1));

    expect(scrollToIndexSpy).toHaveBeenCalledWith({ index: 1, animated: false });
  });

  test('when the last file is removed, then the list moves to the previous page', () => {
    const { rerender } = render(renderPager([first, second, third], 2, 0));

    rerender(renderPager([first, second], 1, 1));

    expect(scrollToIndexSpy).toHaveBeenCalledWith({ index: 1, animated: false });
  });

  test('when a file is removed, then the pages already shown are kept', () => {
    const { rerender } = render(renderPager([first, second, third], 0, 0));
    mountedPages.mockClear();

    rerender(renderPager([first, second], 0, 1));

    expect(mountedPages).not.toHaveBeenCalled();
  });
});
