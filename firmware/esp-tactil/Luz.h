#pragma once
#include <Arduino.h>

// Qué color toca según el enlace con Lemo, no según el router: con Wi-Fi y Lemo cerrado, rojo.
//   Rojo: Lemo no pregunta. Amarillo: recién conectado, con huecos repetidos o poca señal. Verde: estable.
// Medido con la placa: sin problemas el hueco mayor es de 0,42 s por Wi-Fi y casi siempre menos de 0,8 por
// Bluetooth. Perdiendo cuatro de cada diez mensajes hay huecos de 0,7 a 0,9 s cada pocos segundos.
enum class Color : uint8_t { Rojo, Amarillo, Verde };

class Calidad {
 public:
  static constexpr uint32_t CORTE = 1600, HUECO_WIFI = 700, HUECO_BLE = 1000;  // ms. Lemo pregunta cada 180.
  static constexpr uint32_t ESTABLE = 5000, REPETIDO = 10000;

  // Una pregunta de Lemo, ya comprobada.
  constexpr void pregunta(uint32_t now, uint32_t hueco) {
    if (!viva_ || now - ultima_ >= CORTE) {
      viva_ = true;
      tropezo_ = false;
      esperar(now, ESTABLE);
    } else if (now - ultima_ > hueco) {
      // Un hueco suelto no dice nada (el PC ocupado, por ejemplo); dos en 10 s, sí.
      if (tropezo_ && now - tropiezo_ < REPETIDO) esperar(now, REPETIDO);
      tropezo_ = true;
      tropiezo_ = now;
    }
    ultima_ = now;
  }
  // Señal en dBm; «mala» es el límite. Se promedia porque salta mucho sin moverse la placa, y para volver a
  // ser buena tiene que mejorar 5 más: así el color no parpadea.
  constexpr void senal(uint32_t now, int dbm, int mala) {
    if (!viva_) return;
    media_ = medida_ ? (media_ * 3 + dbm * 16) / 4 : dbm * 16;
    medida_ = true;
    debil_ = media_ < (debil_ ? mala + 5 : mala) * 16;
    if (debil_) esperar(now, ESTABLE);
  }
  constexpr Color color(uint32_t now) {
    if (viva_ && now - ultima_ >= CORTE) viva_ = medida_ = debil_ = espera_ = false;
    if (!viva_) return Color::Rojo;
    if (espera_ && now - desde_ >= cuanto_) espera_ = false;
    return espera_ ? Color::Amarillo : Color::Verde;
  }

 private:
  constexpr void esperar(uint32_t now, uint32_t cuanto) {
    if (espera_ && cuanto_ - (now - desde_) > cuanto && now - desde_ < cuanto_) return;  // Ya espera más.
    espera_ = true;
    desde_ = now;
    cuanto_ = cuanto;
  }
  bool viva_ = false, espera_ = false, tropezo_ = false, medida_ = false, debil_ = false;
  uint32_t ultima_ = 0, tropiezo_ = 0, desde_ = 0, cuanto_ = 0;
  int media_ = 0;  // Dieciseisavos de dBm.
};

// Pruebas al compilar.
namespace pruebas_luz {
// Preguntas cada 200 ms durante 30 s, salvo un hueco de «largo» ms cada «cada» ms. Color al final.
constexpr Color tras(uint32_t inicio, uint32_t dura, uint32_t largo = 0, uint32_t cada = 1, uint32_t espera = 0) {
  Calidad c;
  uint32_t t = 0, ultima = 0, siguiente = cada;
  while (t <= dura) {
    c.color(inicio + t);
    c.pregunta(inicio + t, Calidad::HUECO_WIFI);
    ultima = t;
    if (largo && t >= siguiente) { siguiente = t + cada; t += largo; }
    else t += 200;
  }
  return c.color(inicio + ultima + espera);
}
constexpr Color consenal(int primero, int despues, int suelta = 0) {
  Calidad c;
  for (uint32_t t = 0; t <= 30000; t += 200) {
    c.pregunta(t, Calidad::HUECO_BLE);
    if (t % 1000 == 0) c.senal(t, suelta && t == 28000 ? suelta : t < 5000 ? primero : despues, -88);
  }
  return c.color(30000);
}
static_assert(Calidad().color(0) == Color::Rojo, "sin nadie, rojo");
static_assert(tras(0, 2000) == Color::Amarillo, "recién conectado aún no es estable");
static_assert(tras(0, 6000) == Color::Verde, "estable");
static_assert(tras(0xffffff00u, 6000) == Color::Verde, "estable al dar la vuelta el reloj");
static_assert(tras(0, 30000, 600, 2000) == Color::Verde, "perder dos preguntas sueltas no cuenta");
static_assert(tras(0, 30000, 900, 25000) == Color::Verde, "un hueco suelto no cuenta");
static_assert(tras(0, 30000, 900, 6000) == Color::Amarillo, "huecos repetidos");
static_assert(tras(0, 30000, 0, 1, 1500) == Color::Verde, "aún no se da por perdido");
static_assert(tras(0, 30000, 0, 1, 1600) == Color::Rojo, "se fue");
static_assert(consenal(-60, -60) == Color::Verde && consenal(-95, -95) == Color::Amarillo, "señal buena y mala");
static_assert(consenal(-60, -60, -101) == Color::Verde, "una lectura mala suelta no cuenta");
static_assert(consenal(-95, -86) == Color::Amarillo, "mejora demasiado poco");
static_assert(consenal(-95, -70) == Color::Verde, "señal recuperada");
}  // namespace pruebas_luz
