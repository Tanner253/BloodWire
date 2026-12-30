using System.Collections;
using System.Collections.Generic;
using BloodWire;
using Newtonsoft.Json.Linq;
using UnityEngine;

// Attach to an empty GameObject. IMGUI works without a Canvas or input bindings.
public sealed class BloodWireArena : MonoBehaviour
{
    public string ServerUrl = "ws://127.0.0.1:8791/wire";
    public string Room = "";
    public string PlayerName = "Unity";

    readonly WireClient client = new WireClient();
    readonly HashSet<KeyCode> keys = new HashSet<KeyCode>();
    JObject frame;
    string status, entry, notice;
    float nextSend;
    bool connected;
    ArenaPin pin;

    void Awake()
    {
        entry = Room;
        client.Status += value => { status = value; keys.Clear(); };
        client.Error += error => { notice = error; connected = false; };
        client.Welcome += _ => { entry = client.Room; notice = ""; };
        client.Frame += state => frame = state;
        client.GameEvent += ev => notice = "Event   " + (string)ev["name"];
    }

    void OnEnable() => Join();

    void Join()
    {
        frame = null;
        notice = "";
        connected = true;
        try { client.Connect(ServerUrl, entry, PlayerName,
            ServerUrl.StartsWith("wss://", System.StringComparison.OrdinalIgnoreCase)
                ? System.Environment.GetEnvironmentVariable("BLOODWIRE_JOIN_KEY") : null); }
        catch (System.Exception error) { notice = error.Message; connected = false; }
    }

    void OnDisable()
    {
        client.Close();
        keys.Clear();
        pin = null;
    }

    void OnApplicationFocus(bool focused) { if (!focused) keys.Clear(); }
    int Held(KeyCode one, KeyCode two) => keys.Contains(one) || keys.Contains(two) ? 1 : 0;

    void Update()
    {
        client.Pump();
        if (!client.Online || Time.unscaledTime < nextSend) return;
        nextSend = Time.unscaledTime + 1f / 45;
        client.Input(Held(KeyCode.D, KeyCode.RightArrow) - Held(KeyCode.A, KeyCode.LeftArrow),
            Held(KeyCode.S, KeyCode.DownArrow) - Held(KeyCode.W, KeyCode.UpArrow),
            (ushort)(keys.Contains(KeyCode.Space) ? 1 : 0));
    }

    void Keyboard(Event e)
    {
        if (e.type == EventType.KeyUp) { keys.Remove(e.keyCode); return; }
        if (e.type != EventType.KeyDown || !client.Online || pin != null) return;
        if (!keys.Add(e.keyCode)) return;
        if (e.keyCode == KeyCode.Space) client.Action("dash");
        if (e.keyCode == KeyCode.F9 && frame != null)
        {
            keys.Clear();
            pin = new ArenaPin();
            StartCoroutine(pin.Capture(ServerUrl, frame, client.Id, msg => { notice = msg; pin = null; }));
            e.Use();
        }
    }

    static void Box(float x, float y, float w, float h, Color tint)
    {
        GUI.color = tint;
        GUI.DrawTexture(new Rect(x, y, w, h), Texture2D.whiteTexture);
        GUI.color = Color.white;
    }

    void OnGUI()
    {
        var old = GUI.matrix;
        float scale = Mathf.Min(Screen.width / 960f, Screen.height / 580f);
        GUI.matrix = Matrix4x4.TRS(new Vector3((Screen.width - 960 * scale) / 2,
            (Screen.height - 580 * scale) / 2), Quaternion.identity, new Vector3(scale, scale, 1));
        Keyboard(Event.current);
        Box(0, 0, 960, 580, new Color(.035f, .044f, .08f));
        GUI.Label(new Rect(20, 14, 260, 28), "BLOODWIRE   /   UNITY      " + status);
        GUI.Label(new Rect(275, 14, 260, 28), notice);
        if (connected)
        {
            if (client.Online && GUI.Button(new Rect(550, 9, 160, 30), "Copy   " + client.Room))
                GUIUtility.systemCopyBuffer = client.Room;
            if (GUI.Button(new Rect(720, 9, 100, 30), "Dash")) client.Action("dash");
            if (GUI.Button(new Rect(830, 9, 110, 30), "Leave"))
            {
                client.Close();
                connected = false;
                frame = null;
                pin = null;
                entry = "";
            }
        }
        else
        {
            entry = GUI.TextField(new Rect(650, 9, 140, 30), entry, 7);
            if (GUI.Button(new Rect(800, 9, 140, 30), entry.Length == 0 ? "Create room" : "Join room"))
            {
                GUI.FocusControl(null);
                Join();
            }
        }
        Box(0, 48, 960, 480, new Color(.07f, .09f, .15f));
        for (int x = 0; x < 960; x += 48)
            for (int y = 0; y < 480; y += 48)
                Box(x, y + 48, 2, 2, new Color(.18f, .22f, .32f));
        if (frame != null) DrawFrame();
        if (pin != null) pin.Draw();
        else GUI.Label(new Rect(20, 544, 920, 30),
            "WASD / arrows    Move          Space    Dash          F9    Note                             " +
            (connected ? "Copy the room code to invite a friend." : "Enter a room code or leave it blank to host."));
        GUI.matrix = old;
    }

    void DrawFrame()
    {
        var world = frame["world"];
        // The Studio demo arena is 1200 × 720. The game template is 960 × 480.
        float sx = world == null ? .8f : 1f, sy = world == null ? 2f / 3f : 1f;
        if ((world?["pickups"] ?? frame["pickups"]) is JArray sparks)
            foreach (var spark in sparks)
                Box((float)spark["x"] * sx - 5, (float)spark["y"] * sy + 43, 10, 10, new Color(1, .82f, .25f));
        foreach (var p in (JArray)frame["players"])
        {
            float x = (float)p["x"] * sx, y = (float)p["y"] * sy + 48;
            if (!ColorUtility.TryParseHtmlString((string)p["color"] ?? "", out var tint)) tint = Color.cyan;
            if ((bool?)p["connected"] == false) tint = Color.gray;
            if ((string)p["id"] == client.Id) Box(x - 16, y - 16, 32, 32, Color.white);
            Box(x - 13, y - 13, 26, 26, tint);
            GUI.Label(new Rect(Mathf.Clamp(x - 35, 0, 838), y - 39, 122, 25), p["name"] + "   " + p["score"]);
        }
        var winner = (string)world?["winner"];
        if (!string.IsNullOrEmpty(winner) && GUI.Button(new Rect(350, 255, 260, 48), winner + " wins    /    Play again"))
            client.Action("again");
    }
}
