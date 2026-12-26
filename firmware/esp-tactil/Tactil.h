#pragma once
#include <Arduino.h>

// Los mismos gestos que LemoTouch.h de ESP-Face, sin atarse a un pin.
// Sensor activo en HIGH: toque (<650 ms), doble toque (<350 ms entre toques) y mantener.
enum class Gesto : uint8_t { Nada, Toque, Doble, Mantener, Soltar };

class Tactil {
 public:
  // Si al arrancar ya está tocado, espera a que se suelte antes de contar nada.
  constexpr void begin(uint32_t now, bool raw) { raw_ = stable_ = raw; changedAt_ = now; armed_ = !raw; }
  constexpr bool mantenido() const { return armed_ && stable_ && hold_; }

  constexpr Gesto sample(uint32_t now, bool raw) {
    if (raw != raw_) { raw_ = raw; changedAt_ = now; }
    // Una segunda pulsación dentro del plazo puede seguir en antirrebote.
    if (!stable_ && taps_ && now - releasedAt_ >= 350 && !(raw_ && changedAt_ - releasedAt_ < 350)) {
      const bool twice = taps_ == 2;
      taps_ = 0;
      return twice ? Gesto::Doble : Gesto::Toque;
    }
    if (raw_ != stable_ && now - changedAt_ >= 35) {
      stable_ = raw_;
      if (!armed_) { if (!stable_) armed_ = true; return Gesto::Nada; }
      if (stable_) { downAt_ = now; hold_ = false; }
      else if (hold_) { taps_ = 0; hold_ = false; return Gesto::Soltar; }
      else { if (taps_ < 2) ++taps_; releasedAt_ = now; }
    }
    if (armed_ && stable_ && !hold_ && now - downAt_ >= 650) {
      hold_ = true; taps_ = 0; return Gesto::Mantener;
    }
    return Gesto::Nada;
  }

 private:
  bool raw_ = false, stable_ = false, hold_ = false, armed_ = true;
  uint8_t taps_ = 0;
  uint32_t changedAt_ = 0, downAt_ = 0, releasedAt_ = 0;
};

// Los tiempos se comprueban al compilar: si un cambio rompe un gesto, no compila.
static_assert([] {
  Tactil t;
  using G = Gesto;
  for (unsigned start : {0u, 200u}) {
    t.sample(start, true); t.sample(start + 40, true); t.sample(start + 80, false);
    if (t.sample(start + 120, false) != G::Nada) return false;
  }
  if (t.sample(670, false) != G::Doble || t.sample(680, false) != G::Nada) return false;
  t.sample(700, true); t.sample(735, true);
  if (t.sample(1384, true) != G::Nada || t.sample(1385, true) != G::Mantener || !t.mantenido()) return false;
  t.sample(1500, false);
  if (t.sample(1535, false) != G::Soltar || t.mantenido() || t.sample(1900, false) != G::Nada) return false;
  t.sample(2000, true); t.sample(2040, true); t.sample(2080, false); t.sample(2120, false);
  if (t.sample(2469, false) != G::Nada || t.sample(2470, false) != G::Toque || t.sample(2480, false) != G::Nada) return false;
  // Un roce de menos de 35 ms no cuenta.
  t.sample(3000, true); t.sample(3020, false);
  if (t.sample(3500, false) != G::Nada) return false;
  // Arranca con el dedo puesto: no hay gesto hasta soltar y volver a tocar.
  Tactil u;
  u.begin(0, true);
  if (u.sample(5000, true) != G::Nada || u.mantenido()) return false;
  u.sample(5100, false); u.sample(5140, false);
  u.sample(5200, true); u.sample(5240, true); u.sample(5300, false); u.sample(5340, false);
  return u.sample(5690, false) == G::Toque;
}(), "Los gestos del táctil han cambiado");
