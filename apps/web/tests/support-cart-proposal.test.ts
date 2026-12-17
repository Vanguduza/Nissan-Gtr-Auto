import assert from "node:assert/strict";
import { test } from "node:test";
import { parseSupportCartProposal, parseSupportCartConfirmation } from "../lib/support-cart-proposal.ts";

const cart="30000000-0000-4000-8000-000000000001";
const product="50000000-0000-4000-8000-000000000001";
const proposal="30000000-0000-4000-8000-000000000002";
const record={proposal_id:proposal,cart_id:cart,product_id:product,title:"Synthetic filter",
  quantity:1,currency:"USD",unit_price:12.50,core_charge:2,subtotal:14.50,expires_at:"2026-12-15T09:00:00Z"};

test("proposal parser only accepts exact cart and product, finite monetary values and one unit",()=>{
 assert.deepEqual(parseSupportCartProposal(record,cart,product),record);
 for(const fields of [
  {cart_id:proposal},{product_id:proposal},{proposal_id:"bad"},{quantity:2},{currency:"EUR"},
  {unit_price:"12.50"},{unit_price:0},{core_charge:-1},{subtotal:Infinity},{expires_at:"invalid"},
  {title:""},{title:"x".repeat(151)},
 ])assert.equal(parseSupportCartProposal({...record,...fields},cart,product),null);
});
test("confirmation requires an exact receipt or server refresh signal",()=>{
 assert.deepEqual(parseSupportCartConfirmation({status:"confirmed",line_id:proposal}),{status:"confirmed",lineId:proposal});
 assert.deepEqual(parseSupportCartConfirmation({status:"refresh_required"}),{status:"refresh_required"});
 for(const raw of [null,true,"confirmed",{status:"confirmed"},{status:"confirmed",line_id:"bad"},{status:"unknown"}])
  assert.equal(parseSupportCartConfirmation(raw),null);
});
