using System;
using System.Diagnostics;
using System.Globalization;
using System.Threading;
using BloodWire;
using Newtonsoft.Json.Linq;

class Smoke
{
    static int Main(string[] args)
    {
        string Get(string key, string fallback)
        {
            int i = Array.IndexOf(args, key);
            return i >= 0 ? args[i + 1] : fallback;
        }

        var url = Get("--url", "ws://127.0.0.1:8791/wire");
        if (!new Uri(url).IsLoopback) return 2;
        var duration = int.Parse(Get("--seconds", "4")) * 1000;
        bool roster = false, failed = false, moved = false, dash = false;
        int welcomes = 0, frames = 0, events = 0, peers = 0;
        float x0 = 0, y0 = 0;
        long ack = 0;
        string id = null;
        CultureInfo.CurrentCulture = CultureInfo.InvariantCulture;

        using (var client = new WireClient())
        {
            client.Status += s => Console.WriteLine("status " + s);
            client.Error += s => { Console.Error.WriteLine("error " + s); failed = true; };
            client.Welcome += m =>
            {
                Console.WriteLine("welcome " + client.Room + " " + client.Id);
                if (id != null && id != client.Id) failed = true;
                id = client.Id;
                welcomes++;
            };
            client.GameEvent += m => { events++; Console.WriteLine("event " + m["name"]); };
            client.Frame += m =>
            {
                var players = (JArray)m["players"];
                if (players.Count >= 4 && !roster)
                {
                    roster = true;
                    foreach (var p in players)
                        Console.WriteLine($"ROSTER tick={m["tick"]} players={players.Count} id={p["id"]} name={p["name"]} x={p["x"]} y={p["y"]} score={p["score"]}");
                }
                foreach (var p in players)
                {
                    if ((string)p["id"] != client.Id) continue;
                    float x = (float)p["x"], y = (float)p["y"];
                    if (frames == 0) { x0 = x; y0 = y; }
                    if (Math.Abs(x0 - x) > 1 || Math.Abs(y0 - y) > 1) moved = true;
                    if (((float?)p["cooldown"] ?? 0) > 0) dash = true;
                    ack = (long?)p["ack"] ?? 0;
                }
                peers = Math.Max(peers, players.Count);
                if (frames++ % 20 == 0) Console.WriteLine($"frame={m["tick"]} peers={peers} ack={ack}");
            };
            client.Connect(url, Get("--room", ""), "Unity", url.StartsWith("wss://") ? Environment.GetEnvironmentVariable("BLOODWIRE_JOIN_KEY") : null);
            var clock = Stopwatch.StartNew();
            long next = 0;
            while (!failed && clock.ElapsedMilliseconds < duration)
            {
                client.Pump();
                if (client.Online && next <= clock.ElapsedMilliseconds)
                {
                    client.Input((float)Math.Cos(next / 525.0), (float)Math.Sin(next / 525.0), 1);
                    if (next == 0) client.Action("dash");
                    next = clock.ElapsedMilliseconds + 33;
                }
                Thread.Sleep(4);
            }
        }
        Console.WriteLine($"welcomes={welcomes} frames={frames} peers={peers} moved={moved} dash={dash} ack={ack} events={events}");
        return !failed && frames > 0 && moved && ack > 0 ? 0 : 1;
    }
}
