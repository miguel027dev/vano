import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createContext,runInContext} from 'node:vm';
import {evaluateGpsPosition,hasRecentGpsFix} from './geolocation.js';
import {nearestOnRoute} from './navigationMotion.js';
import {evaluateRouteDeviation} from './routeDeviation.js';

const base=[-46.7,-23.6];
const latAt=meters=>base[1]+meters/111195;
const geometry={type:'LineString',coordinates:[base,[base[0]+0.02,base[1]]]};
const originTime=10000;
const v1=readFileSync(new URL('../../../static/vano-map.js',import.meta.url),'utf8');
const v2=readFileSync(new URL('../pages/MapPage.jsx',import.meta.url),'utf8');
function v1Replay(){
 const tracker=v1.slice(v1.indexOf('const NAV_OFF_ROUTE_MIN_TRAVEL_M'),v1.indexOf('let destinationConfirmed'));
 const havLine=v1.split('\n').find(line=>line.startsWith('function hav('));
 const gpsAccept=v1.slice(v1.indexOf('function acceptGpsRaw('),v1.indexOf('function requestPosition()'));
 const rerouteGate=v1.split('\n').find(line=>line.includes('const shouldReroute=updateOffRouteTracker'));
 const context=createContext({now:originTime,Date:{now:()=>context.now},requests:0,
   rerouteFrom:()=>{context.requests++;},pushFlowProbe(){},checkLiveTraffic(){},checkEventDisruption(){},pushLivePosition(){},maybeSyncPresence(){}});
 runInContext(`let offRouteCount=0,lastAcceptedGpsTimestamp=0,lastAcceptedGpsKey='';${havLine}\n${tracker}\n${gpsAccept}
 function receive(raw,distance){
   if(!acceptGpsRaw(raw))return;
   const rawMatch={offRoute:distance},m=rawMatch,filtered=raw,p=raw,simulated=false;
   ${rerouteGate}
 }`,context);
 return {fix(ms,dist=51,accuracy=8,speed=0,at=originTime+ms,lon=base[0]){
   context.now=originTime+ms;
   context.receive({lat:latAt(dist),lon,accuracy,speed,ts:at},dist);
   return context.requests;
 }};
}
function v2Replay(){
 const start=v2.indexOf('  useEffect(()=>{',v2.indexOf('  // Two coherent GPS fixes confirm a deviation'));
 const end=v2.indexOf('  // The only readout',start);
 assert.ok(start>=0&&end>start);
 let previousDependencies=null,requests=0;
 const context=createContext({active:true,simActive:false,hasLiveGPS:true,navMode:true,navigator:{onLine:true},route:{geometry},
  demoRoute:false,recalculating:false,dest:{id:'d'},routeVehicle:'car',lastGpsFix:{current:null},rerouteState:{current:{}},
  evaluateRouteDeviation,nearestOnRoute,hasRecentGpsFix,Date:{now:()=>context.now},
  recalculateNavigationRoute(){requests++;},useEffect(callback,dependencies){
    if(previousDependencies?.length===dependencies.length&&dependencies.every((value,index)=>Object.is(value,previousDependencies[index])))return;
    previousDependencies=dependencies;callback();
  }});
 return {fix(ms,dist=51,accuracy=8,at=originTime+ms){
   context.now=originTime+ms;
   const result=evaluateGpsPosition({timestamp:at,coords:{longitude:base[0],latitude:latAt(dist),accuracy,speed:0}},context.lastGpsFix.current,context.now);
   if(result.ok){
     context.lastGpsFix.current=result.fix;
     context.userCoords=result.fix.coords;
     context.telemetry={sourceAt:result.fix.sourceAt,accuracy,speed:0};
     runInContext(v2.slice(start,end),context);
   }
   return requests;
 }};
}

test('V1 reroutes on a second stationary, accurate fix after the dwell threshold',()=>{
 const replay=v1Replay();
 assert.equal(replay.fix(0),0);
 assert.equal(replay.fix(2500),1);
 const early=v1Replay();
 assert.equal(early.fix(0),0);
 assert.equal(early.fix(900),0);
});
test('V1 does not use marginal fixes if accuracy is weak, source timestamp is repeated, or vehicle comes back on route',()=>{
 const weak=v1Replay();
 assert.equal(weak.fix(0,51,30),0);
 assert.equal(weak.fix(2500,51,30),0);
 const repeated=v1Replay();
 assert.equal(repeated.fix(0),0);
 assert.equal(repeated.fix(2500,51,8,0,originTime),0);
 const returned=v1Replay();
 assert.equal(returned.fix(0),0);
 assert.equal(returned.fix(1200,10),0);
 assert.equal(returned.fix(2700),0);
 assert.equal(returned.fix(5000),1);
});
test('V1 moving confirmation remains supported and separated fixes do not establish a stationary deviation',()=>{
 const moving=v1Replay();
 assert.equal(moving.fix(0,75,8,9),0);
 assert.equal(moving.fix(1400,75,8,9),1);
 const separated=v1Replay();
 assert.equal(separated.fix(0),0);
 assert.equal(separated.fix(2500,51,8,0,originTime+2500,base[0]+0.0002),0);
});
test('V2 consumes successive timestamped fixes with identical coordinates and accuracy',()=>{
 const replay=v2Replay();
 assert.equal(replay.fix(0),0);
 assert.equal(replay.fix(650),1);
 assert.equal(replay.fix(1300),1);
});
test('V2 does not count duplicate timestamps or weak/returned fixes as corroboration',()=>{
 const repeated=v2Replay();
 assert.equal(repeated.fix(0),0);
 assert.equal(repeated.fix(650,51,8,originTime),0);
 const weak=v2Replay();
 assert.equal(weak.fix(0,51,50),0);
 assert.equal(weak.fix(650,51,50),0);
 const returned=v2Replay();
 assert.equal(returned.fix(0),0);
 assert.equal(returned.fix(650,8),0);
 assert.equal(returned.fix(1300),0);
});
