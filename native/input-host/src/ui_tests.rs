//! Prueba de ui.rs contra una ventana WPF real (tests/ui-fixture.ps1), que no toma el foco.
//! `cargo test --manifest-path native/input-host/Cargo.toml`. Lo que hizo cada acción se comprueba con los
//! eventos que ve la propia ventana, no con la respuesta del helper.
//! Con la ventana activa y a través de `--ui-serve`: `node scripts/test-windows-ui.mjs` (toma el foco unos segundos).

use std::io::{BufRead, BufReader};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc::{self, Receiver};
use std::time::Duration;

use super::*;

struct Fixture {
    child: Child,
    stdin: Option<ChildStdin>,
    events: Receiver<String>,
    handle: HWND,
    uia: IUIAutomation,
}

impl Drop for Fixture {
    fn drop(&mut self) {
        drop(self.stdin.take()); // cierra la ventana
        std::thread::sleep(Duration::from_millis(300));
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

impl Fixture {
    fn open() -> Self {
        let script = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/ui-fixture.ps1");
        let mut child = Command::new("powershell.exe")
            .args(["-NoProfile", "-NonInteractive", "-STA", "-ExecutionPolicy", "Bypass", "-File", script])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .expect("no se pudo abrir la ventana de prueba");
        let stdin = child.stdin.take();
        let out = BufReader::new(child.stdout.take().unwrap());
        let (tx, events) = mpsc::channel();
        std::thread::spawn(move || out.lines().map_while(Result::ok).for_each(|l| drop(tx.send(l))));
        let hwnd = events.recv_timeout(Duration::from_secs(20)).expect("la ventana de prueba no se abrió");
        let handle = HWND(hwnd.trim().parse::<isize>().expect("hwnd") as *mut _);
        automation().unwrap(); // prepara COM igual que la app
        // La ventana no está en primer plano: sin esto, cada acción espera 2 s a un foco que no llega.
        let uia: IUIAutomation2 = unsafe { CoCreateInstance(&CUIAutomation8, None, CLSCTX_INPROC_SERVER) }.unwrap();
        unsafe { uia.SetAutoSetFocus(false) }.unwrap();
        Fixture { child, stdin, events, handle, uia: uia.cast().unwrap() }
    }

    fn ask(&self, request: Value) -> Result<Value, String> {
        query_window(&self.uia, self.handle, &request, &|| true)
    }

    fn list(&self) -> Vec<Value> {
        let reply = self.ask(json!({})).unwrap();
        let raw = reply.to_string();
        for private in ["PRIVADO", "PRIVADA", "VALOR-COMO-NOMBRE", "Clave", "Solo lectura", "Desactivado"] {
            assert!(!raw.contains(private), "la lista contiene «{private}»: {raw}");
        }
        reply["items"].as_array().unwrap().clone()
    }

    #[track_caller]
    fn find(&self, name: &str) -> Value {
        let items = self.list();
        items.iter().find(|i| i["name"] == name).unwrap_or_else(|| panic!("falta «{name}» en {items:?}")).clone()
    }

    /// Siguiente cambio que vio la ventana.
    #[track_caller]
    fn event(&self) -> Value {
        match self.events.recv_timeout(Duration::from_secs(3)) {
            Ok(line) => serde_json::from_str(&line).unwrap(),
            Err(_) => panic!("la ventana no vio ningún cambio"),
        }
    }

    #[track_caller]
    fn quiet(&self) {
        if let Ok(e) = self.events.recv_timeout(Duration::from_millis(400)) {
            panic!("cambio inesperado en la ventana: {e}");
        }
    }
}

// Una sola prueba: comparte la ventana y el orden importa.
#[test]
fn controls_of_a_real_window() {
    let f = Fixture::open();

    // Botón: como antes, sin estado.
    let save = f.find("Guardar");
    assert_eq!((&save["kind"], save.get("state")), (&json!("Button"), None));
    assert_eq!(f.ask(json!({ "key": save["key"] })), Ok(json!({ "activated": true })));
    assert_eq!(f.event(), json!({ "what": "save", "value": true }));

    // Casilla: dice su estado, y la clave vieja no la vuelve a pulsar (la desmarcaría).
    let check = f.find("Avisos");
    assert_eq!((&check["kind"], &check["state"]), (&json!("CheckBox"), &json!("off")));
    assert_eq!(f.ask(json!({ "key": check["key"] })), Ok(json!({ "activated": true, "state": "on" })));
    assert_eq!(f.event(), json!({ "what": "check", "value": true }));
    assert_eq!(f.ask(json!({ "key": check["key"] })), Err("Changed".into()));
    f.quiet();
    assert_eq!(f.find("Avisos")["state"], "on");

    // Botón de dos estados.
    let bold = f.find("Negrita");
    assert_eq!(bold["state"], "off");
    assert_eq!(f.ask(json!({ "key": bold["key"] })), Ok(json!({ "activated": true, "state": "on" })));
    assert_eq!(f.event(), json!({ "what": "bold", "value": true }));

    // Desplegable: abrir, elegir y cerrar.
    let combo = f.find("Idioma");
    assert_eq!((&combo["kind"], &combo["state"]), (&json!("ComboBox"), &json!("collapsed")));
    assert_eq!(f.ask(json!({ "key": combo["key"] })), Ok(json!({ "activated": true, "state": "expanded" })));
    let option = f.find("Aleman");
    assert_eq!(f.ask(json!({ "key": option["key"] })), Ok(json!({ "activated": true })));
    assert_eq!(f.event(), json!({ "what": "combo", "value": "Aleman" }));
    let open = f.find("Idioma");
    if open["state"] == "expanded" {
        assert_eq!(f.ask(json!({ "key": open["key"] })), Ok(json!({ "activated": true, "state": "collapsed" })));
    }

    // Campo vacío, con el nombre de su etiqueta.
    let city = f.find("Ciudad");
    assert_eq!((&city["kind"], &city["state"]), (&json!("Edit"), &json!("empty")));
    assert!(f.ask(json!({ "key": city["key"] })).is_err(), "sin texto no hace nada");
    f.quiet();
    let text = "Bogotá «ñ» 😀";
    assert_eq!(f.ask(json!({ "key": city["key"], "text": text })), Ok(json!({ "written": true, "matches": true })));
    assert_eq!(f.event(), json!({ "what": "city", "value": text }));
    assert_eq!(f.find("Ciudad")["state"], "filled");

    // Sin nombre ni etiqueta, vale el identificador que le puso la app.
    assert_eq!(f.find("telefono")["kind"], "Edit");

    // Límite del campo: el helper dice si no quedó lo que se pidió.
    let short = f.find("Codigo postal");
    let reply = f.ask(json!({ "key": short["key"], "text": "1234567" })).unwrap();
    let kept = f.event()["value"].as_str().unwrap().to_string();
    assert_eq!(reply, json!({ "written": true, "matches": kept == "1234567" }));

    // Campo con texto: solo se sustituye si se pide.
    let notes = f.find("Notas");
    assert_eq!(notes["state"], "filled");
    assert_eq!(f.ask(json!({ "key": notes["key"], "text": "x" })), Ok(json!({ "written": false, "reason": "filled" })));
    f.quiet();
    assert_eq!(
        f.ask(json!({ "key": notes["key"], "text": "nuevo", "replace": true })),
        Ok(json!({ "written": true, "matches": true }))
    );
    assert_eq!(f.event(), json!({ "what": "notes", "value": "nuevo" }));

    // Varias líneas.
    let multi = f.find("Direccion");
    assert_eq!(f.ask(json!({ "key": multi["key"], "text": "uno\ndos" })), Ok(json!({ "written": true, "matches": true })));
    assert_eq!(f.event()["what"], "multi");

    // Un texto en algo que no es un campo no pulsa nada.
    let save = f.find("Guardar");
    assert!(f.ask(json!({ "key": save["key"], "text": "x" })).is_err());
    f.quiet();

    // Si la ventana deja de ser la activa, no se actúa.
    let gone = query_window(&f.uia, f.handle, &json!({ "key": save["key"] }), &|| false);
    assert_eq!(gone, Err("Changed".into()));
    f.quiet();
}

#[test]
fn line_breaks_compare_equal() {
    assert_eq!(lines("a\r\nb\rc\nd"), "a\nb\nc\nd");
}
