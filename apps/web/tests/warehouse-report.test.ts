import assert from 'node:assert/strict';
import {test} from 'node:test';
import {warehouseCandidates,purchaseReviewUrl,discountReviewUrl} from '../lib/warehouse-report.ts';
test('warehouse review uses measured stock and forecast quantities; excludes conflicting clearance',()=>{
 const k={tier_a_fast_movers:[{oem:'A',on_hand:1,reorder_point:3,reorder_qty:8,qty_sold:22}],open_forecast_suggestions:[{oem:'A',on_hand:1,suggested_qty:9,status:'open'},{oem:'B',suggested_qty:100,status:'closed'}],movement:{reorder_candidates:[{oem:'C',on_hand:0,reorder_point:2,qty_sold:5}],no_sales_stock:[{oem:'D',on_hand:5,qty_sold:0}],long_coverage_stock:[{oem:'A',on_hand:1,qty_sold:0},{oem:'E',on_hand:20,qty_sold:2}]},tier_c_slow_movers:[{oem:'OLD',on_hand:20}]};
 const {replenish,clearance}=warehouseCandidates(k);assert.deepEqual(replenish.map(r=>[r.oem,r.quantity]),[['A',9],['C',null]]);assert.deepEqual(clearance.map(r=>r.oem),['D','E']);assert.match(clearance[0].reason,/No posted sales/);assert.match(clearance[1].reason,/exceeds total units/);
 const p=new URL(purchaseReviewUrl(replenish[0],'warehouse-1'),'https://example.test');assert.equal(p.pathname,'/procurement/orders/new');assert.equal(p.searchParams.get('insight_oem'),'A');assert.equal(p.searchParams.get('insight_qty'),'9');assert.equal(p.searchParams.get('insight_warehouse'),'warehouse-1');assert.equal(new URL(discountReviewUrl('AB 12/3'),'https://example.test').searchParams.get('insight_oem'),'AB 12/3');
});
test('missing evidence does not create false stock or orders',()=>{
 assert.deepEqual(warehouseCandidates(null),{replenish:[],clearance:[]});const r=warehouseCandidates({tier_a_fast_movers:[{oem:'A',on_hand:null,reorder_point:2},{oem:'BAD,QUERY',on_hand:0,reorder_point:2}],movement:{no_sales_stock:[{oem:'X',on_hand:0,qty_sold:0}],long_coverage_stock:[]}});assert.equal(r.replenish.length,0);assert.equal(r.clearance.length,0);
});

test('demand planning outranks static reorder settings and prevents unsupported purchase quantities',()=>{
 const k={tier_a_fast_movers:[{oem:'A',on_hand:1,reorder_point:3,reorder_qty:8}],open_forecast_suggestions:[{oem:'B',suggested_qty:100,status:'open'}],planning:{history_first_record:'2024-01-01',coverage_risk:[{oem:'C',on_hand:10,sold_90d:120,reorder_point:5,review_qty:12},{oem:'D',on_hand:1,sold_90d:90,review_qty:null}]}};
 const c=warehouseCandidates(k).replenish;assert.deepEqual(c.map(x=>[x.oem,x.quantity]),[['A',null],['B',null],['C',12],['D',null]]);assert.equal(new URL(purchaseReviewUrl(c[0],'warehouse-1'),'https://example.test').searchParams.has('insight_qty'),false);assert.equal(new URL(purchaseReviewUrl(c[2],'warehouse-1'),'https://example.test').searchParams.get('insight_qty'),'12');
});
