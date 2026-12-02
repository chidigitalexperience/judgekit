/** Read the first sheet of the Forms export into rows keyed by header text. */
export async function readExport(data: ArrayBuffer): Promise<Record<string, unknown>[]> {
  // Loaded on demand so SheetJS never ships in the judge bundle.
  const XLSX = await import('xlsx');
  const wb = XLSX.read(data, { type: 'array' });
  const sheet = wb.Sheets[wb.SheetNames[0]];
  return XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { raw: true, defval: '' });
}
