using System.Collections.Generic;
using Newtonsoft.Json.Linq;
using UnityEngine;

namespace BloodWire
{
    /// <summary>Publish a local transform and smooth remote visuals in a shared-state room.</summary>
    [DisallowMultipleComponent]
    public sealed class BloodWirePresence : MonoBehaviour
    {
        public string ServerUrl = "ws://127.0.0.1:8792/wire";
        [Tooltip("Send BLOODWIRE_JOIN_KEY to this trusted WSS relay. Leave off for local development.")]
        public bool UseEnvironmentKey;
        [Tooltip("Leave blank to create a room. The assigned code appears here in Play Mode.")]
        public string Room = "";
        public string PlayerName = "Unity";
        [Tooltip("Defaults to this GameObject. Your existing controller keeps moving it.")]
        public Transform LocalPlayer;
        [Tooltip("Optional visual-only prefab, facing local +Z. Leave empty for a simple block.")]
        public GameObject RemotePrefab;
        [Range(1, 60)] public int SendHz = 20;
        [Range(1, 60)] public float Smoothing = 16;

        sealed class Peer
        {
            public Transform View;
            public Vector3 Position;
            public Quaternion Rotation;
        }

        readonly WireClient client = new WireClient();
        readonly Dictionary<string, Peer> peers = new Dictionary<string, Peer>();
        readonly HashSet<string> stale = new HashSet<string>();
        float nextSend;

        void Awake()
        {
            client.Welcome += message => {
                if ((bool?)message["presence"] != true)
                {
                    client.Close();
                    Debug.LogError("Use the BloodWire presence relay for this component.", this);
                    return;
                }
                Room = client.Room;
                Debug.Log("BloodWire presence room " + Room, this);
            };
            client.Error += message => Debug.LogError("BloodWire presence: " + message, this);
            client.Status += _ => { if (!client.Online) ClearViews(); };
            client.Frame += Receive;
        }

        void OnEnable()
        {
            if (RemotePrefab && (RemotePrefab.scene.IsValid() ||
                                 RemotePrefab.GetComponentInChildren<MonoBehaviour>(true)))
            {
                Debug.LogError("Choose a visual prefab asset without scripts for Remote Prefab.", this);
                enabled = false;
                return;
            }
            nextSend = 0;
            string auth = null;
            if (UseEnvironmentKey)
            {
                if (!ServerUrl.StartsWith("wss://", System.StringComparison.OrdinalIgnoreCase))
                {
                    Debug.LogError("A private presence relay requires wss://.", this);
                    enabled = false;
                    return;
                }
                auth = System.Environment.GetEnvironmentVariable("BLOODWIRE_JOIN_KEY");
                if (string.IsNullOrEmpty(auth))
                {
                    Debug.LogError("Set BLOODWIRE_JOIN_KEY before launching Unity.", this);
                    enabled = false;
                    return;
                }
            }
            client.Connect(ServerUrl, Room, PlayerName, auth);
        }

        void LateUpdate()
        {
            client.Pump();
            if (!client.Online) return;
            if (Time.unscaledTime >= nextSend)
            {
                nextSend = Time.unscaledTime + 1f / Mathf.Clamp(SendHz, 1, 60);
                var source = LocalPlayer ? LocalPlayer : transform;
                Vector3 p = source.position;
                // Wire axes match Unity. Yaw is degrees from +Z towards +X.
                client.Sync(new JObject { ["x"] = p.x, ["y"] = p.y, ["z"] = p.z,
                                           ["yaw"] = source.eulerAngles.y });
            }
            float weight = 1 - Mathf.Exp(-Smoothing * Time.unscaledDeltaTime);
            foreach (var peer in peers.Values)
            {
                if (!peer.View) continue;
                peer.View.SetPositionAndRotation(
                    Vector3.Lerp(peer.View.position, peer.Position, weight),
                    Quaternion.Slerp(peer.View.rotation, peer.Rotation, weight));
            }
        }

        static bool Read(JObject state, string axis, out float value)
        {
            value = 0;
            JToken number = state[axis];
            if (number == null || (number.Type != JTokenType.Float && number.Type != JTokenType.Integer)) return false;
            if (!float.TryParse(number.ToString(Newtonsoft.Json.Formatting.None), System.Globalization.NumberStyles.Float,
                                System.Globalization.CultureInfo.InvariantCulture, out value)) return false;
            return Mathf.Abs(value) <= 10000000;
        }

        void Receive(JObject frame)
        {
            stale.Clear();
            stale.UnionWith(peers.Keys);
            foreach (JObject player in frame["players"])
            {
                string id = (string)player["id"];
                if (id == client.Id || !(bool)player["connected"] || !(player["state"] is JObject state) ||
                    !Read(state, "x", out var x) || !Read(state, "y", out var y) ||
                    !Read(state, "z", out var z) || !Read(state, "yaw", out var yaw)) continue;
                var position = new Vector3(x, y, z);
                var rotation = Quaternion.Euler(0, yaw, 0);
                stale.Remove(id);
                if (!peers.TryGetValue(id, out var peer) || !peer.View)
                {
                    var view = RemotePrefab ? Instantiate(RemotePrefab) : MakeBlock();
                    view.name = "BloodWire " + id;
                    view.transform.SetPositionAndRotation(position, rotation);
                    peers[id] = peer = new Peer { View = view.transform };
                }
                peer.Position = position;
                peer.Rotation = rotation;
            }
            foreach (var id in stale)
            {
                if (peers[id].View) Destroy(peers[id].View.gameObject);
                peers.Remove(id);
            }
        }

        static GameObject MakeBlock()
        {
            var block = GameObject.CreatePrimitive(PrimitiveType.Cube);
            // Keep this sample usable in projects without the Physics module.
            var collider = block.GetComponent("BoxCollider");
            if (collider) Destroy(collider);
            block.transform.localScale = new Vector3(0.65f, 1.5f, 0.85f);
            return block;
        }

        void ClearViews()
        {
            foreach (var peer in peers.Values)
                if (peer.View) Destroy(peer.View.gameObject);
            peers.Clear();
        }

        void OnDisable()
        {
            client.Close();
            ClearViews();
        }
    }
}
