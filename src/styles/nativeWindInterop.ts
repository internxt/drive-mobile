import { LinearGradient } from 'expo-linear-gradient';
import { cssInterop } from 'nativewind';
import { Bar } from 'react-native-progress';
import { Check, CaretLeft, CheckCircle, Copy, DotsThree, X } from 'phosphor-react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

cssInterop(LinearGradient, { className: 'style' });
cssInterop(SafeAreaView, { className: 'style' });

const COLOR_FROM_CLASS_NAME = { className: { target: 'style', nativeStyleToProp: { color: true } } } as const;

[X, DotsThree, CaretLeft, CheckCircle, Copy, Check, Bar].forEach((Component) => {
  cssInterop(Component, COLOR_FROM_CLASS_NAME);
});
