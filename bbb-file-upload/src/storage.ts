import fs from 'node:fs';
import path from 'node:path';
import { UPLOADS_DIRECTORY, validLayout } from './layout.js';

export class StorageError extends Error {}
export interface StoredFile { body: NodeJS.ReadableStream; size: number }
export interface StoredRange extends StoredFile { start: number; end: number }
export interface StorageBackend { readonly kind: string; put(meetingId: string, name: string, body: Buffer, mime: string): Promise<void>; list(meetingId: string): Promise<{name:string;size:number}[]>; get(meetingId:string,name:string):Promise<StoredFile|null>; getRange(meetingId:string,name:string,start:number,end?:number):Promise<StoredRange|null> }
export class LocalStorage implements StorageBackend {
  readonly kind = 'local';
  constructor(private basePath: string) {}
  private target(meetingId:string,name:string):string { if (!validLayout(meetingId,name)) throw new StorageError('Invalid storage path'); return path.join(this.basePath, meetingId, UPLOADS_DIRECTORY, name); }
  async put(meetingId:string,name:string,body:Buffer):Promise<void> { const target=this.target(meetingId,name); const tmp=`${target}.tmp`; try { await fs.promises.mkdir(path.dirname(target),{recursive:true}); await fs.promises.writeFile(tmp,body,{flag:'wx'}); await fs.promises.rename(tmp,target); } catch (e) { await fs.promises.rm(tmp,{force:true}).catch(()=>undefined); throw new StorageError('Storage write failed',{cause:e}); } }
  async list(meetingId:string):Promise<{name:string;size:number}[]> { if (!MEETING_ONLY(meetingId)) throw new StorageError('Invalid storage path'); try { const dir=path.join(this.basePath,meetingId,UPLOADS_DIRECTORY); const names=await fs.promises.readdir(dir).catch(e=>{if ((e as NodeJS.ErrnoException).code==='ENOENT') return []; throw e;}); const out=[]; for(const name of names) { if(!validLayout(meetingId,name)) continue; try { const stat=await fs.promises.stat(path.join(dir,name)); if(stat.isFile()) out.push({name,size:stat.size}); } catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT') throw e;} } return out; } catch(e){throw new StorageError('Storage listing failed',{cause:e});} }
  async get(meetingId:string,name:string):Promise<StoredFile|null> { const target=this.target(meetingId,name); try { const stat=await fs.promises.stat(target); return {body:fs.createReadStream(target),size:stat.size}; } catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT') return null; throw new StorageError('Storage read failed',{cause:e});} }
  async getRange(meetingId:string,name:string,start:number,end?:number):Promise<StoredRange|null> { const target=this.target(meetingId,name); try { const stat=await fs.promises.stat(target); if(start>=stat.size) throw new RangeError('Range outside file'); const actualEnd=Math.min(end ?? stat.size-1,stat.size-1); return {body:fs.createReadStream(target,{start,end:actualEnd}),size:stat.size,start,end:actualEnd}; } catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT') return null; if(e instanceof RangeError) throw e; throw new StorageError('Storage read failed',{cause:e});} }
}
const MEETING_ONLY=(meetingId:string)=>/^[0-9a-f]{40}-[0-9]+$/.test(meetingId);
