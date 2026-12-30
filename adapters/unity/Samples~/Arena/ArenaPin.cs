using System;
using System.Collections;
using System.Net.Http;
using System.Text;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using UnityEngine;

// Explicit F9 notes go only to the local game's pin service.
sealed class ArenaPin
{
    string note = "", image;
    Uri target;
    JObject state;
    Action<string> finish;
    bool saving;

    public IEnumerator Capture(string address, JObject frame, string playerId, Action<string> done)
    {
        var url = new Uri(address);
        if (!url.IsLoopback) { done("F9 requires a local host"); yield break; }
        target = new UriBuilder(url.Scheme == "wss" ? "https" : "http", url.Host, url.Port, "/api/pins").Uri;
        finish = done;
        state = new JObject {
            ["myId"] = playerId, ["world"] = frame["world"],
            ["tick"] = frame["tick"], ["players"] = frame["players"],
            ["pickups"] = frame["world"]?["pickups"] ?? frame["pickups"] ?? new JArray()
        };
        yield return new WaitForEndOfFrame();
        var texture = ScreenCapture.CaptureScreenshotAsTexture();
        if (texture == null) { done("No picture available"); yield break; }
        try
        {
            int longest = Math.Max(texture.width, texture.height);
            if (longest > 1600)
            {
                int w = Math.Max(1, texture.width * 1600 / longest), h = Math.Max(1, texture.height * 1600 / longest);
                var previous = RenderTexture.active;
                var temp = RenderTexture.GetTemporary(w, h);
                try
                {
                    Graphics.Blit(texture, temp);
                    RenderTexture.active = temp;
                    UnityEngine.Object.Destroy(texture);
                    texture = new Texture2D(w, h, TextureFormat.RGB24, false);
                    texture.ReadPixels(new Rect(0, 0, w, h), 0, 0);
                    texture.Apply();
                }
                finally { RenderTexture.active = previous; RenderTexture.ReleaseTemporary(temp); }
            }
            image = "data:image/png;base64," + Convert.ToBase64String(texture.EncodeToPNG());
        }
        finally { UnityEngine.Object.Destroy(texture); }
    }

    public void Draw()
    {
        if (image == null) return;
        GUI.Label(new Rect(20, 543, 210, 24), saving ? "Saving…" : "Enter to pin   /   Esc to cancel");
        if (saving) return;
        var e = Event.current;
        if (e.type == EventType.KeyDown && e.keyCode == KeyCode.Escape)
        {
            e.Use();
            finish("Cancelled");
            return;
        }
        if (e.type == EventType.KeyDown && (e.keyCode == KeyCode.Return || e.keyCode == KeyCode.KeypadEnter))
        {
            e.Use();
            if (!string.IsNullOrWhiteSpace(note)) Save();
            return;
        }
        GUI.SetNextControlName("PinNote");
        note = GUI.TextField(new Rect(240, 537, 695, 30), note, 600);
        GUI.FocusControl("PinNote");
    }

    async void Save()
    {
        saving = true;
        try
        {
            var body = new JObject { ["note"] = note, ["frame"] = state, ["image"] = image };
            using (var http = new HttpClient(new HttpClientHandler { AllowAutoRedirect = false, UseProxy = false }))
            using (var data = new StringContent(body.ToString(Formatting.None), Encoding.UTF8, "application/json"))
            {
                http.Timeout = TimeSpan.FromSeconds(6);
                http.DefaultRequestHeaders.Add("Origin", target.GetLeftPart(UriPartial.Authority));
                using (var result = await http.PostAsync(target, data))
                {
                    result.EnsureSuccessStatusCode();
                    var response = JObject.Parse(await result.Content.ReadAsStringAsync());
                    finish("Saved pin " + response["n"]);
                }
            }
        }
        catch (Exception) { finish("Pin failed. Check local pin API."); }
    }
}
