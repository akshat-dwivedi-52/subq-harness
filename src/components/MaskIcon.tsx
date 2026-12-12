/**
 * An icon drawn from an SVG file but coloured by the text colour (`currentColor`), so it follows the theme and hover states like any text. The file's shape is used as a mask; its own
 * colours are ignored. The same helper as the reference app's (genesis), so its icons can be dropped in as they are.
 */
const MaskIcon = ({ src, size = 20 }: { src: string; size?: number }) => {
  const mask = `url(${src})`;
  return (
    <span
      aria-hidden="true"
      className="mask-icon"
      style={{
        width: size,
        height: size,
        maskImage: mask,
        WebkitMaskImage: mask,
      }}
    />
  );
};

export default MaskIcon;
