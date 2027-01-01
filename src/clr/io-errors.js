import { makeException } from '../runtime/errors.js';
import { stringWriter } from './string-writer.js';
import { stringReader } from './string-reader.js';
import { memoryStream } from './memory-stream.js';
import { streamText } from './stream-text.js';
import { binaryReader } from './binary-reader.js';
import { binaryWriter } from './binary-writer.js';
import { virtualFiles } from './virtual-files.js';
import {virtualWatchers,WatcherChangeTypes} from './virtual-watcher.js';
import { DriveType, virtualDrives } from './drives.js';

function constructorFor(name, fallback) {
  return (message, inner = null) => {
    if (message != null && typeof message !== 'string') throw new TypeError('Expected a string message');
    return makeException(name, message ?? fallback, inner);
  };
}

// Only an explicitly mounted virtual tree adds path overloads. A stream
// argument always goes through the original local stream identity check.
export function ioErrors(context = {}) {
  const memory = memoryStream(context);
  memory.globals.DriveType = DriveType;
  const {classes:text,openVirtualWriter} = streamText(context);
  if (context.virtualFiles !== undefined) {
    const watchers = virtualWatchers(context);
    const fromStream = text.StreamReader;
    const {DirectoryInfo,FileInfo,FileStream,FileStreamOptions,openText,openWriterOptions,...globals} = virtualFiles(context.virtualFiles,{
      attachArchive:storage=>context.archiveStorage=storage,
      virtualPathAliases:context.virtualPathAliases,
      virtualWritable:context.virtualWritable,
      newLine:context.environment?.newLine,
      notify:watchers.notify,
      notifyRefresh:watchers.notifyBatch,
      fileMount:context.fileMount,registerCooperative:context.registerCooperative,capture:context.capture,
      entrySignal:context.entrySignal,
      tick:context.tick,tag:context.tag,signal:context.signal,virtualWorkingDirectory:context.virtualWorkingDirectory,
      openVirtualFile:memory.readOnlyFile,createVirtualFile:memory.writableFile,openVirtualReader:fromStream
    });
    text.StreamReader = (source,...args)=>typeof source === 'string'
      ? openText(source,...args) : fromStream(source,...args);
    if (context.virtualWritable === true) {
      const fromMemory = text.StreamWriter;
      text.StreamWriter = (target,...args)=>{
        if (typeof target!=='string') return fromMemory(target,...args);
        if (args.length===1 && typeof args[0]==='object')
          return fromMemory(openWriterOptions(target,args[0]));
        return openVirtualWriter(globals,target,...args);
      };
    }
    Object.assign(memory.classes,{DirectoryInfo,FileInfo,FileStream,FileStreamOptions});
    Object.assign(memory.globals,globals);
    context.readVirtualText = globals.File.ReadAllText;
    memory.classes.FileSystemWatcher = watchers.factory(globals.Path,globals.Directory);
    memory.globals.WatcherChangeTypes = WatcherChangeTypes;
    if (context.virtualDrives !== undefined) {
      const {DriveInfo,GetDrives} = virtualDrives(context,{DirectoryInfo,Path:globals.Path});
      memory.classes.DriveInfo = DriveInfo;
      memory.globals.DriveInfo = Object.freeze({GetDrives});
    }
  }
  return { ...memory, classes: {
    ...memory.classes,
    ...text,
    BinaryReader:binaryReader(context),
    BinaryWriter:binaryWriter(context),
    EndOfStreamException: constructorFor('EndOfStreamException','Unable to read beyond the end of the stream.'),
    FileNotFoundException: constructorFor('FileNotFoundException','Unable to find the specified file.'),
    DirectoryNotFoundException: constructorFor('DirectoryNotFoundException','Could not find a part of the path.'),
    StringWriter: stringWriter(context),
    StringReader: stringReader(context),
    IOException: constructorFor('IOException','I/O error occurred.'),
    InvalidDataException: constructorFor('InvalidDataException','Found invalid data while decoding.'),
  } };
}
