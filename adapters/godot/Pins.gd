## Development-only notes. Snap the last drawn state before showing the editor.
extends CanvasLayer

signal notice(text: String)
var _server := ""
var _snapshot: Dictionary = {}
var _image := ""
var _entry := LineEdit.new()
var _request := HTTPRequest.new()


func setup(host: String, port: int) -> void:
	if host == "127.0.0.1" or host == "localhost":
		_server = "http://%s:%d" % [host, port]
	visible = false
	var shade := ColorRect.new()
	shade.color = Color(0.02, 0.04, 0.1, 0.72)
	shade.size = Vector2(960,600)
	add_child(shade)
	_entry.position = Vector2(202, 274)
	_entry.size = Vector2(556, 52)
	_entry.placeholder_text = "What is wrong here?    Enter to pin    Esc to cancel"
	_entry.max_length = 600
	_entry.text_submitted.connect(_save)
	add_child(_entry)
	_request.timeout = 6
	_request.max_redirects = 0
	_request.request_completed.connect(_completed)
	add_child(_request)


func capture(frame: Dictionary, my_id: String) -> void:
	if _server.is_empty():
		notice.emit("F9 notes require a loopback development server.")
		return
	if frame.is_empty() or not _entry.editable:
		notice.emit("Wait for a frame or for the previous note to save.")
		return
	var image := get_viewport().get_texture().get_image()
	if image == null or image.is_empty():
		notice.emit("Could not read the game screen.")
		return
	_snapshot = frame.duplicate(true)
	_snapshot.myId = my_id
	_snapshot.pickups = _snapshot.world.pickups
	_image = "data:image/png;base64," + Marshalls.raw_to_base64(image.save_png_to_buffer())
	_entry.clear()
	visible = true
	_entry.grab_focus()


func cancel() -> void:
	visible = false
	_entry.release_focus()


func _save(text: String) -> void:
	if text.strip_edges().is_empty() or not _entry.editable:
		return
	var headers := PackedStringArray(["Content-Type: application/json", "Origin: " + _server])
	var body := JSON.stringify({"frame":_snapshot, "note":text.strip_edges(), "image":_image})
	var result := _request.request(_server + "/api/pins", headers, HTTPClient.METHOD_POST, body)
	if result == OK:
		_entry.editable = false
		cancel()
	else:
		notice.emit("Note could not be sent.")


func _completed(result: int, code: int, _headers: PackedStringArray, body: PackedByteArray) -> void:
	_entry.editable = true
	if result == HTTPRequest.RESULT_SUCCESS and code == 201:
		var answer = JSON.parse_string(body.get_string_from_utf8())
		if answer is Dictionary and answer.has("n"):
			notice.emit("Saved pin #%d" % int(answer.n))
			_snapshot = {}
			_image = ""
			return
	notice.emit("Pin failed. Check the local development server.")
	visible = true
	_entry.grab_focus()
