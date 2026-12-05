import type { CSSProperties } from 'react';

export type IconName =
  | 'arrow-down-left'
  | 'arrow-up-right'
  | 'arrows-clockwise'
  | 'arrows-down-up'
  | 'arrows-left-right'
  | 'barcode'
  | 'caret-down'
  | 'caret-left'
  | 'caret-right'
  | 'chart-bar'
  | 'check'
  | 'check-circle'
  | 'clock-counter-clockwise'
  | 'copy'
  | 'dots-three'
  | 'download-simple'
  | 'eye'
  | 'eye-slash'
  | 'file-code'
  | 'file-csv'
  | 'funnel'
  | 'info'
  | 'key'
  | 'list-bullets'
  | 'lock-key'
  | 'magnifying-glass'
  | 'minus'
  | 'moon'
  | 'package'
  | 'pencil-simple'
  | 'plus'
  | 'printer'
  | 'qr-code'
  | 'shield-check'
  | 'sign-in'
  | 'sign-out'
  | 'sliders-horizontal'
  | 'squares-four'
  | 'sun'
  | 'trash'
  | 'upload-simple'
  | 'user'
  | 'users'
  | 'warehouse'
  | 'warning'
  | 'warning-octagon'
  | 'x'
  | 'x-circle';

interface IconProps {
  name: IconName;
  weight?: 'regular' | 'fill';
  size?: number;
  className?: string;
  label?: string;
}

export function Icon({ name, weight = 'regular', size = 16, className = '', label }: IconProps) {
  const src =
    weight === 'fill'
      ? `/assets/interface/phosphor/fill/${name}-fill.svg`
      : `/assets/interface/phosphor/regular/${name}.svg`;

  const maskValue = `url(${src})`;
  const style: CSSProperties = {
    width: size,
    height: size,
    maskImage: maskValue,
    WebkitMaskImage: maskValue,
    maskRepeat: 'no-repeat',
    WebkitMaskRepeat: 'no-repeat',
    maskPosition: 'center',
    WebkitMaskPosition: 'center',
    maskSize: 'contain',
    WebkitMaskSize: 'contain',
  };

  return (
    <span
      className={`inline-block shrink-0 bg-current align-middle ${className}`.trim()}
      style={style}
      aria-hidden={label ? undefined : true}
      role={label ? 'img' : undefined}
      aria-label={label}
    />
  );
}
