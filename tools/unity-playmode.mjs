// Isolated Unity Editor smoke test. Requires a locally licensed editor.
// The checkout and the user's existing Unity projects remain untouched.
import {spawn} from 'node:child_process'
import {mkdir,mkdtemp,writeFile,cp,readFile} from 'node:fs/promises'
import {resolve,join} from 'node:path'
import {once} from 'node:events'
import {startGame} from '../dev.mjs'
const root=resolve(import.meta.dirname,'..')
const exe=process.env.UNITY_EDITOR || 'C:/Program Files/Unity/Hub/Editor/6000.6.4f1/Editor/Unity.exe'
const scratch=join(root,'.cache')
await mkdir(scratch,{recursive:true})
const project=await mkdtemp(join(scratch,'playmode-'))
console.log('Temporary Unity project',project)
for(const sub of ['Assets/Editor','ProjectSettings','Packages']) await mkdir(join(project,sub),{recursive:true})
await writeFile(join(project,'ProjectSettings/ProjectVersion.txt'),'m_EditorVersion: 6000.6.4f1\n')
await cp(join(root,'adapters/unity'),join(project,'Packages/com.bloodwire.client'),{recursive:true})
await cp(join(root,'adapters/unity/Samples~/Arena'),join(project,'Assets/Arena'),{recursive:true})
const dependencies={'com.unity.nuget.newtonsoft-json':'3.2.1'}
for(const name of ['imgui','imageconversion','screencapture']) dependencies['com.unity.modules.'+name]='1.0.0'
await writeFile(join(project,'Packages/manifest.json'),JSON.stringify({dependencies}))
await writeFile(join(project,'Assets/Editor/BloodWireCheck.cs'),`
using System;
using UnityEditor;
using UnityEngine;

[InitializeOnLoad]
public static class BloodWireCheck {
    static BloodWireCheck() {
        EditorApplication.playModeStateChanged += state => {
            if (state == PlayModeStateChange.EnteredPlayMode && SessionState.GetBool("startCheck",false)) {
                Debug.Log("BW_ENTERED_PLAY_MODE");
                new GameObject("BloodWire client").AddComponent<PlayModePlayer>();
            }
        };
    }
    public static void Start() {
        SessionState.SetBool("startCheck",true);
        EditorApplication.EnterPlaymode();
    }
}`)
await writeFile(join(project,'Assets/PlayModePlayer.cs'),`
using UnityEngine;
using BloodWire;
using Newtonsoft.Json.Linq;
using UnityEditor;

public class PlayModePlayer : MonoBehaviour {
    readonly WireClient client = new WireClient();
    float start;
    int frames;
    bool scored, moved;
    void Start() {
        start = Time.realtimeSinceStartup;
        client.Error += e => { Debug.LogError(e); EditorApplication.Exit(3); };
        client.Welcome += m => client.Action("dash");
        client.Frame += frame => {
            frames++;
            var me = (JObject)frame["players"][0];
            scored |= (int)me["score"] >= 1;
            moved |= (float)me["x"] > 180 && (int)me["ack"] > 0;
        };
        client.Connect(System.Environment.GetEnvironmentVariable("BW_SMOKE_ENDPOINT"), "", "Unity");
    }
    float next;
    void Update() {
        client.Pump();
        if (client.Online && Time.realtimeSinceStartup >= next) {
            client.Input(1,0);
            next = Time.realtimeSinceStartup + 0.04f;
        }
        if (moved && scored && frames >= 12) {
            Debug.Log("BW_PLAY_MODE_PASS "+client.Id+" frames="+frames);
            client.Close();
            EditorApplication.Exit(0);
        } else if (Time.realtimeSinceStartup - start > 12) EditorApplication.Exit(4);
    }
    void OnDestroy() {client.Close();}
}`)
const app=await startGame({folder:join(root,'template'),port:0})
const log=join(project,'editor.log')
try{
  const runner=spawn(exe,['-batchmode','-nographics','-projectPath',project,'-executeMethod','BloodWireCheck.Start','-logFile',log],{
    windowsHide:true,timeout:210000,stdio:'ignore',
    env:{...process.env,BW_SMOKE_ENDPOINT:app.url.replace('http:','ws:')+'/wire'}})
  const [code]=await once(runner,'close')
  const lines=(await readFile(log,'utf8')).split(/\r?\n/).filter(s=>/error CS|^BW_|missing dependencies|failed to resolve|invalid dependencies|cannot be found|batchmode aborted/i.test(s))
  console.log(lines.slice(-12).join('\n'))
  if(code || !lines.some(s=>s.includes('BW_PLAY_MODE_PASS')))throw Error('Editor check failed ('+code+'). Inspect the isolated editor.log.')
} finally {await app.close()}
