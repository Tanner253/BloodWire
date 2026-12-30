using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Net.WebSockets;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace BloodWire
{
    /// Pump on the Unity main thread. All callbacks run on the calling thread.
    public sealed class WireClient : IDisposable
    {
        public event Action<JObject> Welcome, Frame, GameEvent;
        public event Action<string> Status, Error;
        public string Room { get; private set; } = "";
        public string Id { get; private set; }
        public bool Online { get; private set; }
        public bool Owner { get; private set; }
        public bool AutoReconnect { get; set; } = true;

        readonly Stopwatch clock = Stopwatch.StartNew();
        struct Packet
        {
            public byte[] Bytes;
            public WebSocketMessageType Type;
        }
        readonly Queue<Packet> outgoing = new Queue<Packet>();
        bool binaryInput;
        readonly byte[] buffer = new byte[256 * 1024];
        ClientWebSocket socket;
        Task connecting, sending;
        Task<WebSocketReceiveResult> receiving;
        Uri endpoint;
        string name, token, auth;
        int used, retries;
        long deadline, nextTry, lastTick;
        uint seq, update;

        public void Connect(string url, string room = "", string name = "Unity", string auth = null)
        {
            var target = new Uri(url, UriKind.Absolute);
            if (target.Scheme != "ws" && target.Scheme != "wss")
                throw new ArgumentException("Use a ws:// or wss:// address.");
            if (!string.IsNullOrEmpty(auth) && target.Scheme != "wss")
                throw new ArgumentException("Private sessions require wss://");
            if (target.UserInfo.Length > 0 || target.Fragment.Length > 0)
                throw new ArgumentException("Credentials and fragments do not belong in a WebSocket URL.");
            Close();
            this.auth = auth;
            endpoint = target;
            Room = (room ?? "").Trim().ToUpperInvariant();
            this.name = name ?? "Unity";
            nextTry = retries = 0;
            Status?.Invoke("connecting");
        }

        public uint Input(float x, float y, ushort buttons = 0)
        {
            if (!Online || outgoing.Count >= 4 || seq == uint.MaxValue) return 0;
            if (binaryInput)
            {
                ++seq;
                unchecked
                {
                    var bytes = new byte[] { 66, 87, 1, 1,
                        (byte)seq, (byte)(seq >> 8), (byte)(seq >> 16), (byte)(seq >> 24),
                        Quantize(x), Quantize(y), (byte)buttons, (byte)(buttons >> 8) };
                    outgoing.Enqueue(new Packet { Bytes = bytes, Type = WebSocketMessageType.Binary });
                }
                return seq;
            }
            var input = new JObject {
                ["type"] = "input", ["seq"] = ++seq, ["buttons"] = (int)buttons,
                ["x"] = Axis(x), ["y"] = Axis(y)
            };
            Send(input);
            return seq;
        }

        static byte Quantize(float v) =>
            unchecked((byte)(int)Math.Round((double)Axis(v) * 127, MidpointRounding.AwayFromZero));

        static float Axis(float v) => float.IsNaN(v) ? 0 : Math.Max(-1, Math.Min(1, v));

        // A shared-state room accepts a complete, flat object for this seat.
        // Its acknowledgements are independent of movement input sequences.
        public uint Sync(JObject state)
        {
            if (!Online || outgoing.Count >= 4 || state == null || update == uint.MaxValue) return 0;
            foreach (var field in state.Properties())
            {
                if (field.Name == "__proto__" || field.Name == "prototype" || field.Name == "constructor") return 0;
                switch (field.Value.Type)
                {
                    case JTokenType.String:
                    case JTokenType.Boolean:
                    case JTokenType.Integer: break;
                    case JTokenType.Float:
                        double n = (double)field.Value;
                        if (double.IsNaN(n) || double.IsInfinity(n)) return 0;
                        break;
                    default: return 0;
                }
            }
            if (state.ToString(Formatting.None).Length > 1024) return 0;
            var packet = new JObject { ["type"] = "sync", ["seq"] = update + 1, ["state"] = state };
            return Send(packet) ? ++update : 0;
        }

        public bool Action(string name, JObject data = null)
        {
            if (!Online || outgoing.Count >= 12) return false;
            return Send(new JObject { ["type"] = "action", ["name"] = name, ["data"] = data ?? new JObject() });
        }

        bool Send(JObject message)
        {
            var bytes = Encoding.UTF8.GetBytes(message.ToString(Formatting.None));
            if (bytes.Length > 4096) return false;
            outgoing.Enqueue(new Packet { Bytes = bytes, Type = WebSocketMessageType.Text });
            return true;
        }

        // No blocking waits. At most one read and one write are in flight.
        public void Pump()
        {
            if (endpoint == null) return;
            try
            {
                if (socket == null)
                {
                    if (clock.ElapsedMilliseconds < nextTry) return;
                    socket = new ClientWebSocket();
                    connecting = socket.ConnectAsync(endpoint, CancellationToken.None);
                    deadline = clock.ElapsedMilliseconds + 6000;
                }
                if (clock.ElapsedMilliseconds > deadline) { Retry("Server timed out"); return; }
                if (connecting != null)
                {
                    if (!connecting.IsCompleted) return;
                    connecting.GetAwaiter().GetResult();
                    connecting = null;
                    var join = new JObject { ["type"] = "join", ["room"] = Room, ["name"] = name };
                    if (token != null) join["token"] = token;
                    if (!string.IsNullOrEmpty(auth)) join["auth"] = auth;
                    if (!Send(join)) { Fail("Join message too large"); return; }
                }
                for (int i = 0; socket != null && i < 32; i++)
                {
                    if (sending != null && sending.IsCompleted)
                    {
                        sending.GetAwaiter().GetResult();
                        sending = null;
                    }
                    if (sending == null && outgoing.Count > 0)
                    {
                        var packet = outgoing.Dequeue();
                        sending = socket.SendAsync(new ArraySegment<byte>(packet.Bytes),
                            packet.Type, true, CancellationToken.None);
                    }
                    if (receiving == null)
                        receiving = socket.ReceiveAsync(new ArraySegment<byte>(buffer, used, buffer.Length - used),
                            CancellationToken.None);
                    if (!receiving.IsCompleted) return;
                    var part = receiving.GetAwaiter().GetResult();
                    receiving = null;
                    if (part.MessageType == WebSocketMessageType.Close) { Retry("Server closed"); return; }
                    if (part.MessageType != WebSocketMessageType.Text) { Fail("Expected JSON text"); return; }
                    used += part.Count;
                    if (!part.EndOfMessage)
                    {
                        if (used == buffer.Length) { Fail("Frame exceeds 256 KiB"); return; }
                        continue;
                    }
                    var text = Encoding.UTF8.GetString(buffer, 0, used);
                    used = 0;
                    deadline = clock.ElapsedMilliseconds + 10000;
                    Dispatch(JObject.Parse(text));
                }
            }
            catch (Exception e) when (e is WebSocketException || e is OperationCanceledException || e is System.IO.IOException)
            {
                Retry(e.Message);
            }
            catch (JsonException) { Fail("Invalid server JSON"); }
        }

        void Dispatch(JObject message)
        {
            switch ((string)message["type"])
            {
                case "welcome":
                    var nextToken = (string)message["token"];
                    seq = (uint?)message["seq"] ?? (token == nextToken ? seq : 0);
                    update = (uint?)message["update"] ?? (token == nextToken ? update : 0);
                    binaryInput = (bool?)message["binaryInput"] == true;
                    token = nextToken;
                    message.Remove("token");
                    Id = (string)message["id"];
                    Room = (string)message["room"];
                    Owner = (bool?)message["owner"] ?? false;
                    lastTick = -1;
                    retries = 0;
                    Online = true;
                    Status?.Invoke("online");
                    Welcome?.Invoke(message);
                    break;
                case "frame":
                    long tick = (long?)message["tick"] ?? -1;
                    if (!Online || tick <= lastTick) break;
                    lastTick = tick;
                    if (message["owner"] != null) Owner = (string)message["owner"] == Id;
                    Frame?.Invoke(message);
                    break;
                case "event": GameEvent?.Invoke(message); break;
                case "error": Fail((string)message["message"] ?? "Server error"); break;
            }
        }

        void DropTransport()
        {
            Online = false;
            socket?.Dispose();
            socket = null;
            connecting = sending = null;
            receiving = null;
            outgoing.Clear();
            used = 0;
        }

        void Retry(string message)
        {
            if (!AutoReconnect) { Fail(message); return; }
            DropTransport();
            nextTry = clock.ElapsedMilliseconds + (250 << Math.Min(3, retries++));
            Status?.Invoke("reconnecting");
        }

        void Fail(string message)
        {
            Close();
            Error?.Invoke(message);
        }

        public void Close()
        {
            if (endpoint == null) return;
            endpoint = null;
            DropTransport();
            Owner = false;
            Id = token = auth = null;
            Room = "";
            seq = update = 0;
            Status?.Invoke("offline");
        }

        public void Dispose() => Close();
    }
}
