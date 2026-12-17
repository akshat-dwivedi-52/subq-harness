import MaskIcon from "./MaskIcon";

/**
 * The folder icon of the whole app (`public/icons/folder.svg`, an 18px outline with a 1.5 stroke), coloured by the text colour like the others. Every place that draws a folder uses this one:
 * its glyph fills about as much of its box as the lucide folder did, so the same sizes (16 in a list, 14 beside small text) look the same.
 */
const FolderIcon = ({ size = 16 }: { size?: number }) => (
  <MaskIcon src="/icons/folder.svg" size={size} />
);

export default FolderIcon;
