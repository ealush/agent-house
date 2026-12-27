/** A file's path over the file itself, in one line: where it's too long its folder gives way first, never its name. */
export function PathName({ path }: { path: string }) {
  const at = path.lastIndexOf('/') + 1;
  return (
    <span className="path-name" title={path}>
      <span className="path-folder">{path.slice(0, at)}</span>
      <span className="path-file">{path.slice(at)}</span>
    </span>
  );
}
