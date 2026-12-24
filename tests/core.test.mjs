import test from 'node:test'; import assert from 'node:assert/strict';
import * as K from '../core.js';
const karte=(id,tags,x={})=>({id,vorne:{text:id},hinten:{text:id+'!'},tags,geaendert:'2026-01-01T00:00:00.000Z',...x});
test('Fächer: +1 bei richtig, -2 bei falsch, Grenzen 1 und 6',()=>{
  assert.deepEqual([1,2,5,6].map(f=>K.nachAntwort(f,true)),[2,3,6,6]);
  assert.deepEqual([1,2,3,4,6].map(f=>K.nachAntwort(f,false)),[1,1,1,2,4]);
});
test('Themenfilter',()=>{
  const g=['Geografie'],h=['Geografie/Hauptstädte'],b=['Bio'];
  const t=(f)=>[g,h,b,[]].map(x=>K.passtThema(x,f));
  assert.deepEqual(t({}),[true,true,true,true]);
  assert.deepEqual(t({Geografie:'nur'}),[true,true,false,false]);
  assert.deepEqual(t({Geografie:'ohne'}),[false,false,true,true]);
  assert.deepEqual(t({Geografie:'nur','Geografie/Hauptstädte':'ohne'}),[true,false,false,false]);
  assert.deepEqual(t({Geografie:'ohne','Geografie/Hauptstädte':'nur'}),[false,true,false,false]);
  assert.equal(K.passtThema(['Geografiewitze'],{Geografie:'nur'}),false);
});
test('Ziehung: Gewichte stimmen, neue Karten ohne Bonus',()=>{
  const karten={},stand={};
  for(let f=1;f<=6;f++)for(let i=0;i<4;i++){const id=`f${f}_${i}`;karten[id]=karte(id,[]);stand[id+':v']={fach:f,zeit:'x'}}
  karten.neu=karte('neu',[]); // noch nie gelernt
  const pool=K.auswahl(karten,stand,{}),n={};
  for(let i=0;i<200000;i++){const a=K.ziehe(pool,stand);n[a.key]=(n[a.key]||0)+1}
  const s=f=>[0,1,2,3].reduce((x,i)=>x+n[`f${f}_${i}:v`],0)/4;
  for(let f=1;f<6;f++)assert.ok(Math.abs(s(f)/s(f+1)-2)<.25,`${f}: ${s(f)/s(f+1)}`);
  assert.ok(Math.abs(n['neu:v']/s(1)-1)<.06);
});
test('Ziehung: keine direkte Wiederholung, kleine und leere Pools',()=>{
  const karten={a:karte('a',[]),b:karte('b',[])},p=K.auswahl(karten,{},{});let z=[];
  for(let i=0;i<100;i++){const a=K.ziehe(p,{},z);assert.notEqual(a.key,z.at(-1));z.push(a.key)}
  assert.equal(K.ziehe([],{}),null); assert.equal(K.ziehe([p[0]],{},['a:v']).key,'a:v');
});
test('Fachauswahl und Rückrichtung haben eigene Fächer',()=>{
  const karten={a:karte('a',[],{beidseitig:true})},stand={'a:v':{fach:3,zeit:'1'}};
  assert.deepEqual(K.auswahl(karten,stand,{faecher:[3]}).map(a=>a.key),['a:v']);
  assert.deepEqual(K.auswahl(karten,stand,{faecher:[1]}).map(a=>a.key),['a:r']);
});
test('Zusammenführen: neueste gewinnt, Reihenfolge egal, nichts geht verloren',()=>{
  const a={x:{fach:3,zeit:'2'},nurA:{fach:2,zeit:'1'}},b={x:{fach:5,zeit:'3'},nurB:{fach:4,zeit:'1'}};
  assert.deepEqual(K.mischeStand(a,b),K.mischeStand(b,a)); assert.equal(K.mischeStand(a,b).x.fach,5);
  assert.equal(Object.keys(K.mischeStand(a,b)).length,3);
});
test('Dateiformat hin und zurück, defekte Datei wirft',()=>{
  const k={a:karte('a',['X/Y']),b:{id:'b',geloescht:true,geaendert:'1'}};
  assert.deepEqual(K.leseKarten(K.schreibeKarten(k)),k); assert.deepEqual(K.leseKarten(K.schreibeKarten({})),{});
  assert.deepEqual(K.leseStand(K.schreibeStand({'a:v':{fach:2}})),{'a:v':{fach:2}});
  assert.throws(()=>K.leseKarten('{"version":1')); assert.throws(()=>K.leseKarten('{}'));
});
test('Zeilen, Stempel',()=>{
  const r=K.zeilenLesen('Deutschland ; Berlin\n\nFrankreich\tParis\nkaputt\nx = y');
  assert.equal(r.karten.length,3); assert.deepEqual(r.fehler,[4]);
  assert.ok(K.stempel('2099-01-01T00:00:00.000Z')>'2099-01-01T00:00:00.000Z');
  assert.equal(K.themaPfad(' Geografie >  Hauptstädte /'),'Geografie/Hauptstädte');
});
