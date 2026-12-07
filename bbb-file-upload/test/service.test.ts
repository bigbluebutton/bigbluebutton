import assert from 'node:assert/strict';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createApp } from '../src/app.js';
import type { Config } from '../src/config.js';
import { LocalStorage } from '../src/storage.js';
import { detectType, FILE_TYPES } from '../src/types.js';

const meeting='0123456789012345678901234567890123456789-1';
const png=Buffer.concat([Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a,0,0,0,0,0x49,0x48,0x44,0x52]),Buffer.from([0,0,0,1,0,0,0,1]),Buffer.alloc(20)]);
const config:Config={expressServer:{host:'127.0.0.1',port:0},storage:{backend:'local',local:{basePath:''}},limits:{maxFileSizeKb:5120,maxImageDimensionPx:4096,maxFilesPerMeeting:1000,maxConcurrentUploadsPerUser:2,maxConcurrentUploads:16},rateLimit:{windowInSeconds:60,maxRequestsPerWindow:60},log:{level:'silent'}};

test('recognizes each supported type and rejects a bad signature',()=>{for(const type of FILE_TYPES){let head:Buffer;if(type.ext==='png')head=png;else if(type.ext==='jpg')head=Buffer.from([0xff,0xd8,0xff]);else if(type.ext==='gif')head=Buffer.from('GIF89a0000');else head=Buffer.from('RIFF0000WEBP');assert.equal(type.matches(head),true);assert.equal(type.matches(Buffer.from('invalid')),false);}assert.equal(detectType(png,'photo.png')?.mime,'image/png');});

test('uploads, reads, and ranges a PNG',async()=>{const dir=await mkdtemp(path.join(tmpdir(),'bbb-fu-'));const server=createApp(config,new LocalStorage(dir)).listen(0);await new Promise<void>(r=>server.once('listening',r));const address=server.address();assert(address&&typeof address==='object');const root=`http://127.0.0.1:${address.port}`;const form=new FormData();form.append('file',new Blob([png]),'Aula de revisão.png');const headers={'Meeting-Id':meeting,'User-Id':'user-1','Upload-Groups':'image','Meeting-Quota-Mb':'100','User-Quota-Mb':'25','Quota-User-Id':'a'.repeat(64)};const uploaded=await fetch(`${root}/upload`,{method:'POST',headers,body:form});assert.equal(uploaded.status,201);const body=await uploaded.json() as {url:string;name:string};assert.equal(body.name,'Aula de revisão.png');const name=body.url.split('/').pop()!;const whole=await fetch(`${root}/files/${meeting}/${name}`);assert.equal(whole.status,200);assert.deepEqual(Buffer.from(await whole.arrayBuffer()),png);const range=await fetch(`${root}/files/${meeting}/${name}`,{headers:{Range:'bytes=0-7'}});assert.equal(range.status,206);assert.equal(range.headers.get('content-range'),`bytes 0-7/${png.length}`);assert.deepEqual(Buffer.from(await range.arrayBuffer()),png.subarray(0,8));assert.deepEqual(await readFile(path.join(dir,meeting,'file-uploads',name)),png);server.close();});

test('rejects malformed identity before multipart parsing',async()=>{const dir=await mkdtemp(path.join(tmpdir(),'bbb-fu-'));const server=createApp(config,new LocalStorage(dir)).listen(0);await new Promise<void>(r=>server.once('listening',r));const address=server.address();assert(address&&typeof address==='object');const response=await fetch(`http://127.0.0.1:${address.port}/upload`,{method:'POST'});assert.equal(response.status,401);assert.deepEqual(await response.json(),{code:'unauthorized'});server.close();});
