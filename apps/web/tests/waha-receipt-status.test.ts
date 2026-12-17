import assert from 'node:assert/strict';
import { test } from 'node:test';
import { canActOnWahaReceipt, parseWahaReceiptStatus, receiptStatusLabels } from '../lib/waha-receipt-status.ts';
const available={state:'available',requestId:'00000000-0000-4000-8000-000000000031',phoneSuffix:'0000',canRequest:true,canCancel:false};
test('request requires explicit consent and valid eligible status',()=>{
 const status=parseWahaReceiptStatus(available);
 assert.ok(status);assert.equal(canActOnWahaReceipt(status,'request',false),false);assert.equal(canActOnWahaReceipt(status,'request',true),true);assert.equal(canActOnWahaReceipt(status,'cancel',true),false);
});
test('unknown or unsafe status is rejected',()=>{
 for(const value of [null,[],{}, {...available,state:'unknown'},{...available,requestId:'not-a-uuid'},{...available,phoneSuffix:'+263700000000'},{...available,canRequest:'true'},{...available,canCancel:true},{...available,state:'read'}])assert.equal(parseWahaReceiptStatus(value),null);
});
test('queued requests can be cancelled but never submitted again',()=>{
 const status=parseWahaReceiptStatus({...available,state:'queued',canRequest:false,canCancel:true});
 assert.ok(status);assert.equal(canActOnWahaReceipt(status,'request',true),false);assert.equal(canActOnWahaReceipt(status,'cancel',false),true);
});
test('uncertain or delivered requests cannot trigger another submission',()=>{
 for(const state of ['uncertain','submitted','provider_accepted','delivered','read','cancelled']){
  const status=parseWahaReceiptStatus({...available,state,canRequest:false});assert.ok(status);assert.equal(canActOnWahaReceipt(status,'request',true),false);assert.equal(canActOnWahaReceipt(status,'cancel',true),false);
 }
 assert.match(receiptStatusLabels.submitted,/not yet confirmed/);assert.match(receiptStatusLabels.uncertain,/could not be confirmed/);
});
test('unexpected private fields are never returned by status decoder',()=>{
 assert.deepEqual(parseWahaReceiptStatus({...available,providerMessageId:'private',accountId:'private',url:'https://fixture.invalid'}),available);
});
