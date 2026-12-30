## Add this Node below your existing Node3D player, or assign Local Player.
## Only world position and heading are published. Local movement stays untouched.
extends Node

const Wire = preload("BloodWire.gd")

@export var server_url := "ws://127.0.0.1:8792/wire"
## Send BLOODWIRE_JOIN_KEY to this trusted WSS relay. Leave off for local development.
@export var use_environment_key := false
@export var room := ""
@export var player_name := "Godot"
@export var local_player: Node3D
## Optional visual-only scene with a Node3D root and no scripts. Face local -Z.
@export var remote_scene: PackedScene
@export_range(1, 60) var send_hz := 20
@export_range(1, 60) var smoothing := 16.0

var wire := Wire.new()
var _peers := {}
var _next_send := 0


func _ready() -> void:
	if not local_player:
		local_player = get_parent() as Node3D
	if not local_player:
		push_error("BloodWire presence needs a Node3D parent or Local Player.")
		set_process(false)
		return
	add_child(wire)
	wire.welcome.connect(_joined)
	wire.frame.connect(_receive)
	wire.status_changed.connect(_status)
	wire.error.connect(func(message: String): push_error("BloodWire presence: " + message))
	var key := ""
	if use_environment_key:
		if not server_url.begins_with("wss://"):
			push_error("A private presence relay requires wss://.")
			return
		key = OS.get_environment("BLOODWIRE_JOIN_KEY")
		if key.is_empty():
			push_error("Set BLOODWIRE_JOIN_KEY before launching Godot.")
			return
	wire.join(server_url, room, player_name, key)


func _joined(message: Dictionary) -> void:
	if message.get("presence") != true:
		wire.leave()
		push_error("Use the BloodWire presence relay for this component.")
		return
	room = message.room
	print("BloodWire presence room ", room)


func _process(delta: float) -> void:
	if wire.status != "online":
		return
	if not is_instance_valid(local_player):
		wire.leave()
		return
	var now := Time.get_ticks_msec()
	if now >= _next_send:
		_next_send = now + roundi(1000.0 / clampi(send_hz, 1, 60))
		var p := local_player.global_position
		# Wire forward is +Z, Godot forward is -Z. Positive wire yaw turns right.
		wire.sync({"x":p.x, "y":p.y, "z":-p.z, "yaw":-local_player.global_rotation_degrees.y})
	var weight := 1.0 - exp(-smoothing * delta)
	for peer: Dictionary in _peers.values():
		var view: Node3D = peer.view
		if not is_instance_valid(view):
			continue
		view.global_position = view.global_position.lerp(peer.position, weight)
		view.rotation.y = lerp_angle(view.rotation.y, peer.yaw, weight)


func _valid(state: Variant) -> bool:
	if not state is Dictionary:
		return false
	for field in ["x", "y", "z", "yaw"]:
		var value: Variant = state.get(field)
		if typeof(value) not in [TYPE_FLOAT, TYPE_INT] or not absf(float(value)) <= 10000000.0:
			return false
	return true


func _receive(frame: Dictionary) -> void:
	var stale := _peers.keys()
	for player: Dictionary in frame.players:
		var id: String = player.id
		if id == wire.id or not player.connected or not _valid(player.get("state")):
			continue
		var state: Dictionary = player.state
		var position := Vector3(state.x, state.y, -state.z)
		var yaw := deg_to_rad(-float(state.yaw))
		stale.erase(id)
		if not _peers.has(id) or not is_instance_valid(_peers[id].view):
			var view := _make_view()
			view.name = "BloodWire " + id
			add_child(view)
			view.top_level = true
			view.global_position = position
			view.rotation.y = yaw
			_peers[id] = {"view":view}
		_peers[id].position = position
		_peers[id].yaw = yaw
	for id in stale:
		_remove(id)


func _make_view() -> Node3D:
	if remote_scene:
		var instance := remote_scene.instantiate()
		if instance is Node3D and _visual_only(instance):
			return instance
		instance.free()
		push_warning("BloodWire needs a Node3D remote scene without scripts. Using a block.")
	var view := MeshInstance3D.new()
	var mesh := BoxMesh.new()
	mesh.size = Vector3(0.65, 1.5, 0.85)
	view.mesh = mesh
	return view


func _visual_only(node: Node) -> bool:
	if node.get_script():
		return false
	for child in node.get_children():
		if not _visual_only(child):
			return false
	return true


func _remove(id: String) -> void:
	if is_instance_valid(_peers[id].view):
		_peers[id].view.queue_free()
	_peers.erase(id)


func _status(status: String) -> void:
	if status != "online":
		for id in _peers.keys():
			_remove(id)
