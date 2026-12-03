import { useEffect, useState } from 'react';
import { collection, doc, onSnapshot, type DocumentData } from 'firebase/firestore';
import { db } from '../firebase';

export type Row = { id: string } & DocumentData;

/** Live list of a whole collection (admin pages: tens to hundreds of docs). */
export function useCollection(name: string): Row[] | null {
  const [rows, setRows] = useState<Row[] | null>(null);
  useEffect(() => onSnapshot(collection(db, name), (s) => setRows(s.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => a.id.localeCompare(b.id)))), [name]);
  return rows;
}

export function useDoc(path: string): DocumentData | null | undefined {
  const [data, setData] = useState<DocumentData | null | undefined>(undefined);
  useEffect(() => onSnapshot(doc(db, path), (d) => setData(d.exists() ? d.data() : null)), [path]);
  return data;
}
