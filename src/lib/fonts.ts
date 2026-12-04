export function cssFontFamily(family: string): string {
  const escaped = family.replace(/["\\\u0000-\u001f\u007f]/g, (char) =>
    '\\' + char.charCodeAt(0).toString(16) + ' '
  );
  return '"' + escaped + '"';
}
