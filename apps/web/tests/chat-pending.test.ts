import assert from "node:assert/strict";
import { test } from "node:test";
import { chatPendingKey, chatWriteFingerprint, readPendingChatWrite, savePendingChatWrite, clearPendingChatWrite } from "../lib/chat-pending.ts";

const actor = "a0000000-0000-4000-8000-000000000001";
const peer = "a0000000-0000-4000-8000-000000000002";
const thread = "b0000000-0000-4000-8000-000000000001";
const requestId = "c0000000-0000-4000-8000-000000000001";
function fakeStorage() {
  const values = new Map<string,string>();
  return { getItem: (key:string) => values.get(key) ?? null, setItem: (key:string,value:string) => {values.set(key,value);}, removeItem: (key:string) => {values.delete(key);} };
}
test("tab retry metadata is actor/thread scoped and omits message body", async () => {
  const storage = fakeStorage();
  const key = chatPendingKey(actor,thread)!;
  const body = "private test message";
  const fingerprint = await chatWriteFingerprint(requestId,body);
  assert.equal(await chatWriteFingerprint(requestId, " "+body+" "), fingerprint);
  assert.notEqual(await chatWriteFingerprint(requestId,body+"!"),fingerprint);
  assert.notEqual(await chatWriteFingerprint(peer,body),fingerprint);
  assert.equal(savePendingChatWrite(storage,key,{requestId,fingerprint}),true);
  assert.equal(storage.getItem(key)?.includes(body),false);
  assert.deepEqual(readPendingChatWrite(storage,key),{requestId,fingerprint});
  assert.equal(readPendingChatWrite(storage,chatPendingKey(peer,thread)!),null);
  assert.equal(readPendingChatWrite(storage,chatPendingKey(actor,peer)!),null);
  clearPendingChatWrite(storage,key,peer);
  assert.equal(readPendingChatWrite(storage,key)?.requestId,requestId);
  clearPendingChatWrite(storage,key,requestId);
  assert.equal(readPendingChatWrite(storage,key),null);
});
test("invalid or unavailable storage cannot fabricate retry metadata", () => {
  const storage = fakeStorage();
  const key = chatPendingKey(actor,thread)!;
  assert.equal(chatPendingKey("bad",thread),null);
  for (const raw of ["null","garbage",'{"requestId":"bad","fingerprint":"abc"}']) {
    storage.setItem(key,raw);
    assert.equal(readPendingChatWrite(storage,key),null);
  }
  const blocked = {getItem:()=>{throw Error("blocked");},setItem:()=>{throw Error("blocked");},removeItem:()=>{throw Error("blocked");}};
  assert.equal(readPendingChatWrite(blocked,key),null);
  assert.equal(savePendingChatWrite(blocked,key,{requestId,fingerprint:"a".repeat(64)}),false);
  clearPendingChatWrite(blocked,key,requestId);
});
