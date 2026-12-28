import { render, screen } from '@testing-library/react-native';
import { WarningIcon } from 'phosphor-react-native';
import PhotosBanner from './PhotosBanner';

jest.mock('src/hooks/useColor', () => ({ __esModule: true, default: () => () => 'black' }));

describe('banner of the Photos screen', () => {
  test('when the text can be tapped, then screen readers announce it as a button', () => {
    render(<PhotosBanner variant="warning" icon={WarningIcon} message="Some message" onActionPress={jest.fn()} />);

    expect(screen.getByRole('button', { name: 'Some message' })).toBeTruthy();
  });

  test('when the text cannot be tapped, then screen readers do not announce it as a button', () => {
    render(<PhotosBanner variant="warning" icon={WarningIcon} message="Some message" />);

    expect(screen.queryByRole('button')).toBeNull();
  });
});
