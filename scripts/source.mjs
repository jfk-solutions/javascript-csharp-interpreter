import {readFile} from 'node:fs/promises';

// Keep encoding detection at the file boundary. The interpreter takes text.
export async function readSource(path) {
  const bytes = await readFile(path);
  if (bytes[0] === 255 && bytes[1] === 254)
    return new TextDecoder('utf-16le',{fatal:true}).decode(bytes);
  if (bytes[0] === 254 && bytes[1] === 255)
    return new TextDecoder('utf-16be',{fatal:true}).decode(bytes);
  try {
    return new TextDecoder('utf-8',{fatal:true}).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}
