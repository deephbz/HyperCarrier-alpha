import "./bound.ts";
import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { WorkingSet } from "../src/pi/working-set.ts";

// The outline over indexed rows (ordinals, window, first line, version cache) is a property:
// outline-delta.property.test.ts. This case keeps the Pi ingestion path: prompts beyond the tail and a branch switch.

test("outline: Pi covers users beyond the tail and replaces the selected branch", async t => {
 const dir=mkdtempSync(join(tmpdir(),'ampi-outline-pi-'));
 const source={host:'demo',cacheDir:join(dir,'cache'),path:'/synthetic/session.jsonl',file:join(dir,'copy.jsonl')};
 mkdirSync(source.cacheDir);
 const message=(i:number,parentId:string|null)=>({type:'message',id:'e'+i,parentId,message:{role:i%2?'assistant':'user',content:[{type:'text',text:'Line '+i}]}});
 writeFileSync(source.file,[{type:'session',id:'demo'},...Array.from({length:650},(_,i)=>message(i,i?'e'+(i-1):null))].map(x=>JSON.stringify(x)).join('\n')+'\n');
 const store=new WorkingSet('demo',source.cacheDir);
 t.after(async()=>{await store.close();rmSync(dir,{recursive:true,force:true});});
 const data=(await store.refresh(source))!;
 assert.ok(store.tail(source,data,false).more);
 const first=store.outline(source.path);
 assert.equal(first.totalEntries,650);assert.equal(first.users[0]!.id,'e0');assert.equal(first.users.length,325);
 appendFileSync(source.file,JSON.stringify(message(700,'e0'))+'\n');
 await store.refresh(source);
 const branch=store.outline(source.path);
 assert.notEqual(branch.version,first.version);assert.equal(branch.totalEntries,2);
 assert.deepEqual(branch.users.map(x=>x.id),['e0','e700']);
});

