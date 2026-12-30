// Real Unity Editor Play Mode + Godot headless, in isolated projects.
// Requires a licensed editor and Godot 4.5.1. Run from the DevKit root.
import {spawn} from 'node:child_process'
import {cp, mkdir, mkdtemp, readFile, writeFile} from 'node:fs/promises'
import {join, resolve} from 'node:path'
import {setTimeout as sleep} from 'node:timers/promises'
import {startPresence} from '../../tools/presence.mjs'

const root = resolve(import.meta.dirname, '../..')
const editor = process.env.UNITY_EDITOR || 'C:/Program Files/Unity/Hub/Editor/6000.6.4f1/Editor/Unity.exe'
const godot = process.env.GODOT || join(root, '.toolchain/godot/Godot_v4.5.1-stable_win64_console.exe')
await mkdir(join(root,'.cache'), {recursive:true})
const dir = await mkdtemp(join(root,'.cache/presence-'))
const project = join(dir,'unity')
const gd = join(dir,'godot')
console.log('Temporary projects', dir)
for (const sub of ['Assets/Editor','ProjectSettings','Packages']) {
  await mkdir(join(project,sub), {recursive:true})
}
await mkdir(gd)
for (const name of ['BloodWire.gd','BloodWirePresence.gd']) {
  await cp(join(import.meta.dirname,name),join(gd,name))
}
await writeFile(join(gd,'project.godot'),'config_version=5\n[application]\nconfig/name="Presence test"\n')
await writeFile(join(project,'ProjectSettings/ProjectVersion.txt'),'m_EditorVersion: 6000.6.4f1\n')
await cp(join(root,'adapters/unity'),join(project,'Packages/com.bloodwire.client'),{recursive:true})
await writeFile(join(project,'Packages/manifest.json'),JSON.stringify({
  dependencies:{'com.unity.nuget.newtonsoft-json':'3.2.1'}
}))

// The first pose from each engine must be exact. Each then sends a second
// pose and checks an intermediate position plus the final position and yaw.
await writeFile(join(gd,'Check.gd'), `
extends SceneTree

var player: Node3D
var link
var initial := false
var smoothed := false
var finished := false

func _initialize() -> void:
    run.call_deferred()

func run() -> void:
    player = Node3D.new()
    root.add_child(player)
    player.position = Vector3(10,20,-30)
    player.rotation_degrees.y = -45
    link = preload("BloodWirePresence.gd").new()
    link.server_url = OS.get_environment("BW_TEST_URL")
    player.add_child(link)

func _process(_delta: float) -> bool:
    if not link:
        return false
    var remote: Node3D
    for node in link.get_children():
        if node is Node3D:
            remote = node
    if not remote:
        if finished:
            print("BW_GODOT_PASS pose, smoothing, yaw and despawn")
            quit(0)
        return false
    var p := remote.global_position
    var yaw := remote.rotation_degrees.y
    if p.distance_to(Vector3(1,2,-3)) < 0.01 and absf(yaw + 45) < 0.1:
        initial = true
    if initial and p.x > 1.01 and p.x < 1.99:
        smoothed = true
    if smoothed and p.distance_to(Vector3(2,4,-6)) < 0.01 and absf(yaw + 90) < 0.1:
        player.position = Vector3(20,40,-60)
        player.rotation_degrees.y = -90
        finished = true
    return false
`)

await writeFile(join(project,'Assets/Editor/PresenceCheck.cs'), `
using UnityEditor;
using UnityEngine;

[InitializeOnLoad]
public static class PresenceCheck {
    static PresenceCheck() {
        EditorApplication.playModeStateChanged += state => {
            if (state == PlayModeStateChange.EnteredPlayMode && SessionState.GetBool("checkPresence",false))
                new GameObject("Test driver").AddComponent<PresencePlayer>();
        };
    }
    public static void Start() {
        SessionState.SetBool("checkPresence",true);
        EditorApplication.EnterPlaymode();
    }
}
`)

await writeFile(join(project,'Assets/PresencePlayer.cs'), `
using UnityEngine;
using UnityEditor;
using BloodWire;

public class PresencePlayer : MonoBehaviour {
    GameObject local;
    string remote;
    float start;
    bool initial, changed, smoothed;
    void Start() {
        start = Time.realtimeSinceStartup;
        remote = "BloodWire " + System.Environment.GetEnvironmentVariable("BW_TEST_PEER");
        local = new GameObject("Local player");
        local.SetActive(false);
        local.transform.SetPositionAndRotation(new Vector3(1,2,3), Quaternion.Euler(0,45,0));
        var presence = local.AddComponent<BloodWirePresence>();
        presence.ServerUrl = System.Environment.GetEnvironmentVariable("BW_TEST_URL");
        presence.Room = System.Environment.GetEnvironmentVariable("BW_TEST_ROOM");
        local.SetActive(true);
    }
    void Update() {
        float elapsed = Time.realtimeSinceStartup - start;
        if (elapsed > 12) { EditorApplication.Exit(4); return; }
        var view = GameObject.Find(remote);
        if (!view) return;
        var p = view.transform.position;
        float yaw = view.transform.eulerAngles.y;
        if (Vector3.Distance(p, new Vector3(10,20,30)) < .01f && Mathf.Abs(yaw-45) < .1f) initial = true;
        if (initial && elapsed > 1 && !changed) {
            local.transform.SetPositionAndRotation(new Vector3(2,4,6), Quaternion.Euler(0,90,0));
            changed = true;
        }
        if (changed && p.x > 10.1f && p.x < 19.9f) smoothed = true;
        if (smoothed && Vector3.Distance(p, new Vector3(20,40,60)) < .01f && Mathf.Abs(yaw-90) < .1f) {
            Debug.Log("BW_UNITY_PASS pose, smoothing and yaw");
            local.SetActive(false);
            EditorApplication.Exit(0);
        }
    }
}
`)

const relay = await startPresence({port:0})
const children = []
function launch(exe, args, env = {}) {
  const proc = spawn(exe,args,{
    windowsHide:true, timeout:240000, stdio:['ignore','pipe','pipe'],
    env:{...process.env, BW_TEST_URL:relay.url.replace('http:','ws:')+'/wire', ...env}
  })
  children.push(proc)
  const run = {log:'', done:false}
  for (const pipe of [proc.stdout,proc.stderr]) pipe.on('data',s => {run.log+=s})
  run.exit = new Promise(resolve => {
    proc.once('error',e => {run.done=true;run.log+=e.message;resolve(-1)})
    proc.once('close',code => {run.done=true;resolve(code)})
  })
  return run
}

try {
  const client = launch(godot,['--headless','--path',gd,'--script','Check.gd'])
  async function waitFor(test, stage) {
    const deadline = performance.now() + 9000
    while (!test()) {
      if (client.done || performance.now()>deadline) throw Error('Godot failed during '+stage+'\n'+client.log)
      await sleep(20)
    }
  }
  const room = () => relay.hub.rooms.values().next().value
  await waitFor(() => room()?.members.size === 1, 'join')
  const seat = room().members.values().next().value
  await waitFor(() => seat.update >= 4, 'initial publish')
  const socket = seat.ws, seq = seat.update
  socket.terminate()
  await waitFor(() => seat.ws && seat.ws !== socket && seat.update > seq, 'resume')
  console.log('Godot resumed',seat.id,'with new state acknowledged')

  const log = join(project,'editor.log')
  const unity = launch(editor,[
    '-batchmode','-nographics','-projectPath',project,
    '-executeMethod','PresenceCheck.Start','-logFile',log
  ], {BW_TEST_ROOM:room().id, BW_TEST_PEER:seat.id})
  const code = await unity.exit
  const lines = (await readFile(log,'utf8').catch(()=>unity.log)).split(/\r?\n/)
  const pass = lines.find(line => line.startsWith('BW_UNITY_PASS'))
  if (code !== 0 || !pass) throw Error('Unity failed ('+code+'). Inspect '+log+'\n'+unity.log+'\n'+client.log)
  console.log(pass)
  await waitFor(() => client.done,'despawn')
  if (await client.exit !== 0 || !client.log.includes('BW_GODOT_PASS')) throw Error(client.log)
  console.log(client.log.trim())
} finally {
  for (const proc of children) if (proc.exitCode === null) proc.kill()
  await relay.close()
}
