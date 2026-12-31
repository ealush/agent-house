/** A file's path over the file itself, in one line: where it's too long its folder gives way first, never its name.
 * Under a title that already says the name, `folderOnly` leaves the name out. */
export function PathName({ path, folderOnly = false }: { path: string; folderOnly?: boolean }) {
  const at = path.lastIndexOf('/') + 1;
  return (
    <span className="path-name" title={path}>
      <span className="path-folder">{path.slice(0, at)}</span>
      {!folderOnly && <span className="path-file">{path.slice(at)}</span>}
    </span>
  );
}
