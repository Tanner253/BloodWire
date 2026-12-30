## Reusable BloodWire client for Godot 4. Add it to your scene tree, connect
## the signals you need, then call join(). The game owns all rendering.
extends Node

signal welcome(message: Dictionary)
signal frame(message: Dictionary)
signal event(message: Dictionary)
signal error(message: String)
signal status_changed(status: String)

var id := ""
var room := ""
var is_host := false
var status := "offline"
var seq := 0
var _binary_input := false
var update := 0
var _peer: WebSocketPeer
var _name := ""
var _url := ""
var _token := ""
var _auth := ""
var _tick := -1
var _retry_at := 0
var _backoff := 250
var _opened_at := 0


func join(url: String, code := "", player_name := "Godot", auth := "") -> void:
	leave()
	if not auth.is_empty() and not url.begins_with("wss://"):
		error.emit("Private sessions require wss://")
		return
	_auth = auth
	room = code.strip_edges().to_upper()
	_name = player_name
	_url = url
	_open()


func leave() -> void:
	if _peer:
		_peer.close()
	_peer = null
	_retry_at = 0
	_backoff = 250
	_token = ""
	_auth = ""
	id = ""
	is_host = false
	seq = 0
	update = 0
	_set_status("offline")


## Publish a held direction at about 30 Hz. Zero means the input was not sent.
func send_input(x: float, y: float, buttons := 0) -> int:
	if status != "online" or seq >= 4294967295 or not is_finite(x) or not is_finite(y):
		return 0
	if _binary_input:
		var bytes := PackedByteArray([66, 87, 1, 1])
		bytes.resize(12)
		bytes.encode_u32(4, seq + 1)
		bytes.encode_s8(8, roundi(clampf(x, -1, 1) * 127))
		bytes.encode_s8(9, roundi(clampf(y, -1, 1) * 127))
		bytes.encode_u16(10, buttons & 65535)
		if _peer.send(bytes, WebSocketPeer.WRITE_MODE_BINARY) != OK:
			return 0
		seq += 1
		return seq
	var packet := {"type":"input", "seq":seq + 1, "x":clampf(x,-1,1),
			"y":clampf(y,-1,1), "buttons":buttons & 65535}
	if _send(packet):
		seq += 1
		return seq
	return 0


## Replace this seat's complete shared state. A return value of zero means unsent.
func sync(state: Dictionary) -> int:
	if status != "online" or update >= 4294967295:
		return 0
	for field in state:
		if typeof(field) != TYPE_STRING or field in ["__proto__", "constructor", "prototype"]:
			return 0
		match typeof(state[field]):
			TYPE_BOOL, TYPE_STRING, TYPE_INT:
				pass
			TYPE_FLOAT:
				if not is_finite(state[field]):
					return 0
			_:
				return 0
	if JSON.stringify(state).to_utf16_buffer().size() > 2048:
		return 0
	var packet := {"type":"sync", "seq":update + 1, "state":state}
	if JSON.stringify(packet).to_utf8_buffer().size() > 4096 or not _send(packet):
		return 0
	update += 1
	return update


func action(action_name: String, data: Dictionary = {}) -> bool:
	return status == "online" and _send({"type":"action", "name":action_name, "data":data})


func _send(packet: Dictionary) -> bool:
	return _peer != null and _peer.get_ready_state() == WebSocketPeer.STATE_OPEN \
			and _peer.send_text(JSON.stringify(packet)) == OK


func _set_status(value: String) -> void:
	if status != value:
		status = value
		status_changed.emit(status)


func _open() -> void:
	_retry_at = 0
	_peer = WebSocketPeer.new()
	_peer.inbound_buffer_size = 524288
	_opened_at = Time.get_ticks_msec()
	if _peer.connect_to_url(_url) != OK:
		_retry()
		return
	_set_status("connecting")


func _retry() -> void:
	_peer = null
	_retry_at = Time.get_ticks_msec() + _backoff
	_backoff = mini(4000, _backoff * 2)
	_set_status("reconnecting")


func _process(_delta: float) -> void:
	var now := Time.get_ticks_msec()
	if not _peer:
		if _retry_at > 0 and now >= _retry_at:
			_open()
		return
	_peer.poll()
	var state := _peer.get_ready_state()
	if state == WebSocketPeer.STATE_OPEN and status == "connecting":
		var request := {"type":"join", "room":room, "name":_name}
		if not _auth.is_empty():
			request.auth = _auth
		if _token != "":
			request.token = _token
		if not _send(request):
			_retry()
			return
		_set_status("joining")
	while _peer and _peer.get_available_packet_count() > 0:
		var message = JSON.parse_string(_peer.get_packet().get_string_from_utf8())
		if message is Dictionary:
			_receive(message)
	if _peer and (state == WebSocketPeer.STATE_CLOSED or (status != "online" and now - _opened_at > 7000)):
		_retry()


func _receive(message: Dictionary) -> void:
	match message.get("type", ""):
		"welcome":
			id = message.id
			room = message.room
			is_host = message.owner
			update = int(message.get("update", update if _token == message.token else 0))
			_token = message.token
			seq = int(message.get("seq", 0))
			_binary_input = message.get("binaryInput", false) == true
			_tick = -1
			_backoff = 250
			# Keep the reconnect credential out of game state and diagnostics.
			message.erase("token")
			_set_status("online")
			welcome.emit(message)
		"frame":
			if int(message.tick) <= _tick:
				return
			_tick = int(message.tick)
			is_host = message.get("owner", "") == id
			frame.emit(message)
		"event":
			event.emit(message)
		"error":
			leave()
			error.emit(message.get("message", "Server error"))


func _exit_tree() -> void:
	leave()
