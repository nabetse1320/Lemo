#pragma once
#include <Arduino.h>
#include <BLEDevice.h>
#include <BLEServer.h>
#include <Preferences.h>
#include <WiFi.h>
#include <atomic>
#include <host/ble_gap.h>
#include <mbedtls/base64.h>
#include "Enlace.h"

// Bluetooth y Wi-Fi. Sin preparar (sin clave) las dos radios están apagadas. Se prepara por USB:
//   LEMO-CONFIG 1 <turno> <clave: 32 hex> <red en base64 | -> <contraseña en base64 | ->
// Sin red queda solo Bluetooth y se borra la que hubiera. La placa cuenta cómo le va, sin datos secretos:
//   LEMO-RED 1 <mac> <huella | -> <turno> <apagado | buscando | ok | fallo:N> <ip | ->
class Radio : BLECharacteristicCallbacks, BLEServerCallbacks {
 public:
  explicit Radio(Enlace& enlace) : enlace_(enlace) {}

  void begin() {
    guardado_.begin("lemo-tactil", false);
    WiFi.persistent(false);
    WiFi.setAutoReconnect(false);  // Reintenta update(): dos a la vez se estorban.
    WiFi.onEvent([this](arduino_event_id_t evento, arduino_event_info_t info) {
      if (evento == ARDUINO_EVENT_WIFI_STA_GOT_IP) { fallo_ = 0; conectado_ = true; }
      if (evento == ARDUINO_EVENT_WIFI_STA_LOST_IP) conectado_ = false;
      if (evento != ARDUINO_EVENT_WIFI_STA_DISCONNECTED) return;
      conectado_ = false;
      // Al reintentar se desconecta ella misma: ese aviso taparía el motivo de verdad.
      const int motivo = info.wifi_sta_disconnected.reason;
      if (motivo != WIFI_REASON_ASSOC_LEAVE && motivo != WIFI_REASON_STA_LEAVING) fallo_ = motivo;
    });
    enlace_.clave(guardado_.getString("clave", ""));
    encender();
  }

  void update() {
    enlace_.atenderWifi(conectado_);
    if (red_.length() && !conectado_ && millis() - intento_ > 10000) conectar();
    if (millis() - medido_ >= 1000) { medido_ = millis(); medir(); }
    if (!servidor_) return;
    const bool dentro = servidor_->getConnectedCount() > 0;
    if (dentro != dentro_) { dentro_ = dentro; cambio_ = millis(); pedidas_ = 0; }
    if (dentro && pedidas_ < 5 && millis() - cambio_ > 1500 + 3000u * pedidas_) aligerar();
    // Quien se conecta y no firma en 15 s deja sitio: solo cabe un equipo.
    if (dentro && !enlace_.porBluetooth() && millis() - cambio_ > 15000) {
      servidor_->disconnect(servidor_->getConnId());
      cambio_ = millis();
    }
    // Al irse el PC, el anuncio no siempre vuelve solo.
    if (!dentro && millis() - anuncio_ > 2000) { BLEDevice::startAdvertising(); anuncio_ = millis(); }
  }

  // Una línea llegada por USB. true si cambió la configuración.
  bool configurar(const String& linea) {
    char turno[9], clave[33], red[65], pass[129];
    if (sscanf(linea.c_str(), "LEMO-CONFIG 1 %8[0-9a-f] %32[0-9A-F] %64s %128s", turno, clave, red, pass) != 4) return false;
    String nueva, secreta;
    if (strlen(clave) != 32 || !base64(red, nueva, 32) || !base64(pass, secreta, 63)) return false;
    if (secreta.length() && secreta.length() < 8) return false;
    guardado_.putString("clave", clave);
    guardado_.putString("red", nueva);
    guardado_.putString("pass", secreta);
    turno_ = turno;
    enlace_.clave(clave);
    encender();
    return true;
  }

  // Señal del enlace en uso, en dBm. 0 = sin medir.
  int senal() const { return dbm_; }

  String informe() {
    String estado = !red_.length() ? "apagado" : conectado_ ? "ok"
      : fallo_ ? "fallo:" + String(fallo_.load()) : "buscando";
    return "LEMO-RED 1 " + mac() + " " + enlace_.huella() + " " + turno_ + " " + estado + " " +
      (red_.length() && conectado_ ? WiFi.localIP().toString() : String("-"));
  }

 private:
  static String mac() {
    const uint64_t m = ESP.getEfuseMac();
    char texto[13];
    for (int i = 0; i < 6; ++i) snprintf(texto + 2 * i, 3, "%02x", unsigned(m >> (8 * i)) & 0xff);
    return texto;
  }
  static bool base64(const char* texto, String& salida, size_t maximo) {
    if (!strcmp(texto, "-")) return true;
    uint8_t datos[97];
    size_t n = 0;
    if (mbedtls_base64_decode(datos, sizeof datos - 1, &n, (const uint8_t*)texto, strlen(texto)) || !n || n > maximo) return false;
    datos[n] = 0;
    if (strlen((char*)datos) != n) return false;
    salida = (char*)datos;
    return true;
  }
  void medir() {
    int8_t dbm = 0;
    if (enlace_.porBluetooth()) {
      if (ble_gap_conn_rssi(servidor_->getConnId(), &dbm) || dbm == 127) dbm = 0;
    } else if (conectado_) dbm = WiFi.RSSI();
    dbm_ = dbm;
    if (dbm) enlace_.senal(dbm, enlace_.porBluetooth() ? -88 : -75);
  }
  // Windows espacia el enlace al poco de conectar y cada trama pasa de 80 a 500 ms: una orden larga no acabaría.
  // Se le pide volver a 15-30 ms, unas pocas veces por conexión.
  void aligerar() {
    ++pedidas_;
    ble_gap_conn_desc enlace;
    if (ble_gap_conn_find(servidor_->getConnId(), &enlace) || enlace.conn_itvl <= 24) return;
    ble_gap_upd_params cadencia = {};
    cadencia.itvl_min = 12;  // x 1,25 ms
    cadencia.itvl_max = 24;
    cadencia.supervision_timeout = 400;  // x 10 ms
    ble_gap_update_params(servidor_->getConnId(), &cadencia);
  }
  void conectar() {
    intento_ = millis();
    conectado_ = false;  // WiFi.status() tarda en enterarse y daría por buena la red anterior.
    WiFi.disconnect();
    // Si estaba a medias de otra conexión, no arranca: se repite en 1 s.
    if (WiFi.begin(red_.c_str(), pass_.c_str()) == WL_CONNECT_FAILED) intento_ -= 9000;
  }
  void encender() {
    if (!enlace_.conClave()) return;
    red_ = guardado_.getString("red", "");
    pass_ = guardado_.getString("pass", "");
    fallo_ = 0;
    if (red_.length()) {
      WiFi.mode(WIFI_STA);
      WiFi.setHostname("lemo-tactil");
      // Menos consumo, como en ESP-Face. En las pruebas a 20 dBm la placa se reinició dos veces por falta de
      // corriente; no se pudo demostrar que fuera por esto (0 de 150 conexiones con cada potencia).
      WiFi.setTxPower(WIFI_POWER_13dBm);
      conectar();
    } else WiFi.mode(WIFI_OFF);
    if (servidor_) return;
    BLEDevice::init("Lemo");
    BLEDevice::setMTU(517);  // Las órdenes largas van en trozos de hasta 500 bytes.
    servidor_ = BLEDevice::createServer();
    servidor_->setCallbacks(this);
    BLEService* servicio = servidor_->createService("f47d1e00-7a4b-4c9a-9e2e-00facecafe01");
    servicio->createCharacteristic("f47d1e03-7a4b-4c9a-9e2e-00facecafe01",
      BLECharacteristic::PROPERTY_WRITE | BLECharacteristic::PROPERTY_READ)->setCallbacks(this);
    servicio->start();
    BLEAdvertising* anuncio = BLEDevice::getAdvertising();
    BLEAdvertisementData datos;
    datos.setFlags(0x06);
    datos.setCompleteServices(BLEUUID("f47d1e00-7a4b-4c9a-9e2e-00facecafe01"));
    datos.setName("Lemo");
    anuncio->setAdvertisementData(datos);
    anuncio->setScanResponse(false);
    anuncio->start();
  }
  void onWrite(BLECharacteristic* c) override {
    const auto datos = c->getValue();
    static uint8_t p[512];  // La tarea del Bluetooth tiene poca pila y es la única que llega aquí.
    size_t n = datos.length();
    if (n < 49 || n > sizeof p) n = 0;
    else {
      memcpy(p, datos.c_str(), n);
      n = n == 66 && p[0] == 'Q' ? enlace_.responder(p, true) : enlace_.tramar(p, n, 500, Via::Ble);
    }
    c->setValue(p, n);
  }

  Enlace& enlace_;
  Preferences guardado_;
  BLEServer* servidor_ = nullptr;
  std::atomic<int> fallo_{0};
  std::atomic<bool> conectado_{false};
  String red_, pass_, turno_ = "0";
  bool dentro_ = false;
  int dbm_ = 0, pedidas_ = 0;
  uint32_t medido_ = 0, intento_ = 0, cambio_ = 0, anuncio_ = 0;
};
