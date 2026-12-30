extends Node2D

const BloodWire = preload("res://BloodWire.gd")
const Pins = preload("res://Pins.gd")
const FIELD := Vector2(0, 60)
const DASH := Rect2(766, 550, 174, 39)
const GOLD := Color("#ffdc5a")
const MINT := Color("#37e4e7")
const SOFT := Color("#a8b5d8")

var wire := BloodWire.new()
var pins: Pins
var latest: Dictionary = {}
var drawn: Dictionary = {}
var smoke := false
var started := 0
var send_after := 0
var max_players := 0
var moved := false
var acknowledged := false
var sent_dash := false
var saw_boost := false
var start_point := Vector2.INF
var first_frame_time := 0
var tip := ""
var tip_until := 0
var error_text := ""
var dragging := false
var sparks: Array = []


func option(flag: String, fallback: String) -> String:
	var args := OS.get_cmdline_user_args()
	var i := args.find(flag)
	if i >= 0 and i + 1 < args.size():
		return args[i + 1]
	return fallback


func _ready() -> void:
	var host := option("--host", "127.0.0.1")
	var port := int(option("--port", "8791"))
	smoke = OS.get_cmdline_user_args().has("--smoke")
	started = Time.get_ticks_msec()
	add_child(wire)
	if not smoke:
		pins = Pins.new()
		add_child(pins)
		pins.setup(host, port)
		pins.notice.connect(_notify)
	wire.welcome.connect(_welcome)
	wire.frame.connect(_frame)
	wire.event.connect(_event)
	wire.error.connect(_error)
	var secure := OS.get_cmdline_user_args().has("--tls")
	var scheme := "wss" if secure else "ws"
	var key := OS.get_environment("BLOODWIRE_JOIN_KEY") if secure else ""
	wire.join("%s://%s:%d/wire" % [scheme, host, port], option("--room",""), option("--name","Godot"), key)


func _welcome(message: Dictionary) -> void:
	print("BloodWire welcome room=%s id=%s" % [message.room, message.id])
	latest = {}
	error_text = ""


func _frame(packet: Dictionary) -> void:
	latest = packet
	if not smoke:
		return
	if latest.players.size() > max_players:
		max_players = latest.players.size()
		print("BloodWire frame players=%d tick=%d" % [max_players, int(latest.tick)])
		for p in latest.players:
			print("ROSTER tick=%d players=%d id=%s name=%s x=%.10f y=%.10f score=%d" % [
				int(latest.tick), max_players, p.id, p.name, p.x, p.y, int(p.score)])
	var me := local_player()
	if me.is_empty():
		return
	var point := Vector2(me.x, me.y)
	if start_point == Vector2.INF:
		start_point = point
		first_frame_time = Time.get_ticks_msec()
	moved = moved or point.distance_to(start_point) > 8
	acknowledged = acknowledged or me.ack > 0
	saw_boost = saw_boost or me.cooldown > 0


func _event(packet: Dictionary) -> void:
	if packet.name == "spark" and not smoke:
		sparks.append({"position":Vector2(packet.data.x, packet.data.y), "time":Time.get_ticks_msec()})


func _error(message: String) -> void:
	error_text = message
	printerr("BloodWire: ", message)
	if smoke:
		get_tree().quit(1)


func local_player() -> Dictionary:
	for p in latest.get("players", []):
		if p.id == wire.id:
			return p
	return {}


func _process(_delta: float) -> void:
	var now := Time.get_ticks_msec()
	if smoke and now - started >= 9000:
		var ok := moved and acknowledged and sent_dash and saw_boost
		print("BloodWire smoke players=%d moved=%s ack=%s dash=%s" % [max_players, moved, acknowledged, saw_boost])
		wire.leave()
		get_tree().quit(0 if ok else 1)
		return
	if not smoke:
		queue_redraw()
	if wire.status != "online" or latest.is_empty() or now < send_after:
		return
	send_after = now + 32
	var axis := Vector2.ZERO
	if smoke:
		var elapsed := now - first_frame_time
		axis = Vector2.RIGHT.rotated(floor(elapsed / 800.0) * PI / 2.0)
		if elapsed >= 180 and not sent_dash:
			sent_dash = wire.action("dash")
			print("BloodWire action dash sent=", sent_dash)
	elif not pins.visible and DisplayServer.window_is_focused():
		axis = controls()
	wire.send_input(axis.x, axis.y)


func controls() -> Vector2:
	var me := local_player()
	if dragging and not me.is_empty():
		return ((get_global_mouse_position() - FIELD - Vector2(me.x,me.y)) / 22).limit_length()
	var direction := Vector2.ZERO
	if Input.is_key_pressed(KEY_LEFT) or Input.is_physical_key_pressed(KEY_A):
		direction.x -= 1
	if Input.is_key_pressed(KEY_RIGHT) or Input.is_physical_key_pressed(KEY_D):
		direction.x += 1
	if Input.is_key_pressed(KEY_UP) or Input.is_physical_key_pressed(KEY_W):
		direction.y -= 1
	if Input.is_key_pressed(KEY_DOWN) or Input.is_physical_key_pressed(KEY_S):
		direction.y += 1
	return direction.normalized()


func _input(event: InputEvent) -> void:
	if smoke:
		return
	if event is InputEventKey and event.pressed and not event.echo:
		if pins.visible:
			if event.keycode == KEY_ESCAPE:
				pins.cancel()
			return
		if event.keycode == KEY_F9:
			dragging = false
			pins.capture(drawn, wire.id)
		if event.keycode == KEY_SPACE:
			_action()
	if event is InputEventMouseButton and event.button_index == MOUSE_BUTTON_LEFT:
		dragging = false
		if event.pressed and not pins.visible:
			if DASH.has_point(event.position):
				_action()
			elif Rect2(FIELD,Vector2(960,480)).has_point(event.position):
				dragging = true


func _action() -> void:
	if not latest.is_empty():
		wire.action("again" if latest.world.winner != "" else "dash")


func _notify(text: String) -> void:
	tip = text
	tip_until = Time.get_ticks_msec() + 2800

func label(text: String, x: float, y: float, color: Color, size := 15) -> void:
	draw_string(ThemeDB.fallback_font, Vector2(x,y), text, HORIZONTAL_ALIGNMENT_LEFT, -1, size, color)


func centered(text: String, point: Vector2, color: Color, size := 15) -> void:
	var font := ThemeDB.fallback_font
	var pos := point - Vector2(font.get_string_size(text,HORIZONTAL_ALIGNMENT_LEFT,-1,size).x / 2, 0)
	draw_string_outline(font, pos, text, HORIZONTAL_ALIGNMENT_LEFT, -1, size, 4, Color("#080e1b"))
	draw_string(font, pos, text, HORIZONTAL_ALIGNMENT_LEFT, -1, size, color)


func bolt(point: Vector2, scale_factor: float, color: Color) -> void:
	var vertices := PackedVector2Array()
	for p in [Vector2(0,-11),Vector2(8,-11),Vector2(1,-2),Vector2(7,-2),Vector2(-6,12),Vector2(-2,2),Vector2(-9,2)]:
		vertices.append(point + p * scale_factor)
	draw_colored_polygon(vertices,color)


func halo(point: Vector2, color: Color, radius: int) -> void:
	for i in 7:
		draw_circle(point, radius - i*2.5, Color(color,0.033))


func draw_floor() -> void:
	draw_rect(Rect2(FIELD,Vector2(960,480)),Color("#10162e"))
	for x in range(0,960,40):
		draw_line(FIELD+Vector2(x,0),FIELD+Vector2(x,480),Color("#181f3b"))
	for y in range(0,480,40):
		draw_line(FIELD+Vector2(0,y),FIELD+Vector2(960,y),Color("#181f3b"))
	var center := Vector2(480,300)
	draw_dashed_line(Vector2(15,300),Vector2(945,300),Color("#293459"),1,7)
	draw_dashed_line(Vector2(480,75),Vector2(480,525),Color("#293459"),1,7)
	draw_circle(center,71,Color("#151c39"))
	for radius in [71,76,106]:
		draw_arc(center,radius,0,TAU,100,Color("#2b3559"),1,true)
	bolt(center,3,Color("#293258"))
	draw_rect(Rect2(11,71,938,458),Color("#344463"),false,1)
	for sign_x in [-1,1]:
		for sign_y in [-1,1]:
			var pos := center + Vector2(473 * sign_x,233 * sign_y)
			var color := MINT if sign_x != sign_y else Color("#9168ff")
			var rail := PackedVector2Array([pos - Vector2(153*sign_x,0),
				pos - Vector2(28*sign_x,0),pos - Vector2(0,28*sign_y),pos - Vector2(0,112*sign_y)])
			draw_polyline(rail,Color(color,0.12),10,true)
			draw_polyline(rail,color,3,true)


func draw_pilot(p: Dictionary) -> void:
	var pos := FIELD + Vector2(p.x,p.y)
	var color := Color.from_string(p.color, MINT) if p.connected else Color("#627288")
	var direction := Vector2(p.dx,p.dy)
	if p.boost > 0:
		draw_line(pos-80*direction,pos,Color(color,0.25),10,true)
		draw_line(pos-55*direction,pos,color,3,true)
	halo(pos,color,35)
	draw_circle(pos,21,Color("#060e1c"))
	draw_circle(pos,19,color)
	draw_circle(pos,17,Color("#202b4c"))
	draw_circle(pos-Vector2(0,3),15,color)
	draw_circle(pos+Vector2(0,4),13,color.darkened(0.25))
	draw_rect(Rect2(pos-Vector2(10,8),Vector2(20,16)),Color("#0a1026"))
	for side in [-1,1]:
		draw_circle(pos + Vector2(8*side,0),8,Color("#0a1026"))
		draw_circle(pos + Vector2(6*side,0) + direction*2,3,color)
	draw_circle(pos+direction*26,3,color)
	var text: String = "YOU" if p.id == wire.id else p.name
	centered(text,Vector2(clampf(pos.x,50,910),pos.y-26),color,13)


func _draw() -> void:
	if smoke:
		return
	drawn = latest
	draw_floor()
	bolt(Vector2(26,29),1.2,GOLD)
	label("SPARK RUSH",45,36,GOLD,19)
	label("ROOM  " + wire.room,813,35,SOFT,15)
	if drawn.is_empty():
		centered(error_text if error_text else "Connecting…", Vector2(480,300),SOFT,22)
		return
	var phase := float(drawn.tick)/20
	for spark in drawn.world.pickups:
		var point := FIELD + Vector2(spark.x, spark.y + 2*sin(phase))
		halo(point,GOLD,28)
		draw_circle(point,13,GOLD)
		draw_circle(point,12,Color("#41263a"))
		bolt(point,0.8,GOLD)
		phase += 1.25
	var slot := 0
	for p in drawn.players:
		draw_pilot(p)
		var text := "%s   %d" % [str(p.name).left(12),int(p.score)]
		label(text,193+slot*153,35,Color.from_string(p.color,MINT),14)
		slot += 1
	var now := Time.get_ticks_msec()
	while not sparks.is_empty() and now-sparks.front().time > 400:
		sparks.pop_front()
	for spark in sparks:
		var f := (now-float(spark.time))/400
		draw_arc(FIELD+spark.position,12+45*f,0,TAU,40,Color(GOLD,1-f),2,true)
	var me := local_player()
	var charged: bool = not me.is_empty() and me.cooldown <= 0
	var winner: String = drawn.world.winner
	if winner:
		draw_rect(Rect2(FIELD,Vector2(960,480)),Color(0.02,0.04,0.1,0.7))
		centered(winner + " wins!",Vector2(480,295),GOLD,30)
		centered("Space to play again",Vector2(480,327),Color.WHITE,16)
	draw_rect(DASH,Color("#20293e"))
	var charge := 1.0 if me.is_empty() else 1.0-float(me.cooldown)/1.25
	draw_rect(Rect2(DASH.position,Vector2(174*charge,3)),MINT)
	centered("PLAY AGAIN" if winner else "SPACE   DASH",Vector2(853,575),MINT if charged else SOFT,14)
	var hint := "WASD, arrows or drag to move     /     First to %d sparks     /     F9   Pin a note" % int(drawn.world.goal)
	if wire.status != "online":
		hint = error_text if error_text else wire.status.capitalize()
	label(tip if now < tip_until else hint,20,575,SOFT,15)
