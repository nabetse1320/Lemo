#pragma once
#include <Arduino.h>
#include <cJSON.h>
#include "Pines.h"
#include "Programas.h"

// Lo que Lemo puede pedir a la placa por el canal de Enlace.h. Una orden es un objeto JSON con «o» (cuál) y sus
// datos; la respuesta, {"ok":true,…} o {"ok":false,"error":"…"} con el motivo en español.
class Ordenes {
 public:
  Ordenes(Pines& pines, Programas& programas) : pines_(pines), programas_(programas) {}

  // Texto de malloc.
  char* ejecutar(const char* texto) {
    cJSON* e = cJSON_Parse(texto);
    cJSON* s = cJSON_CreateObject();
    const char* error = e ? hacer(e, s) : "Orden ilegible";
    cJSON_AddBoolToObject(s, "ok", !error);
    if (error) cJSON_AddStringToObject(s, "error", error);
    char* salida = cJSON_PrintUnformatted(s);
    cJSON_Delete(e);
    cJSON_Delete(s);
    return salida;
  }

 private:
  static const char* texto(const cJSON* e, const char* clave) {
    const cJSON* v = cJSON_GetObjectItemCaseSensitive(e, clave);
    return cJSON_IsString(v) ? v->valuestring : nullptr;
  }
  static double numero(const cJSON* e, const char* clave, double falta) {
    const cJSON* v = cJSON_GetObjectItemCaseSensitive(e, clave);
    return cJSON_IsNumber(v) ? v->valuedouble : cJSON_IsBool(v) ? cJSON_IsTrue(v) : falta;
  }
  static uint32_t natural(const cJSON* e, const char* clave, uint32_t falta) {
    const double n = numero(e, clave, falta);
    return n >= 0 && n <= 4e9 ? uint32_t(n) : UINT32_MAX;
  }

  static Plazo plazo(const cJSON* e, uint32_t ms) { return {natural(e, "ms", ms), natural(e, "veces", 1), natural(e, "hueco", 150)}; }

  const char* hacer(const cJSON* e, cJSON* s) {
    const char* o = texto(e, "o");
    const char* n = texto(e, "n");
    const int p = int(numero(e, "p", -1));
    if (!o) return "Falta la orden";
    if (!strcmp(o, "estado")) { estado(s); return nullptr; }
    if (!strcmp(o, "modo")) {
      Pines::Modo m;
      if (!Pines::modoPorNombre(texto(e, "m"), m)) return "Modo no válido";
      return pines_.modo(p, m, Pines::LEMO);
    }
    if (!strcmp(o, "poner")) return pines_.poner(p, numero(e, "v", 0) != 0, Pines::LEMO, plazo(e, 0));
    if (!strcmp(o, "pwm")) return pines_.pwm(p, numero(e, "v", -1), natural(e, "hz", 1000), Pines::LEMO, plazo(e, 0));
    if (!strcmp(o, "servo")) return pines_.servo(p, numero(e, "v", -1), Pines::LEMO);
    if (!strcmp(o, "tono")) return pines_.tono(p, natural(e, "hz", 0), Pines::LEMO, plazo(e, 300));
    if (!strcmp(o, "leer")) {
      int v = 0;
      const bool analogico = numero(e, "a", 0) != 0;
      if (const char* error = analogico ? pines_.leerAnalogico(p, Pines::LEMO, v) : pines_.leer(p, Pines::LEMO, v)) return error;
      cJSON_AddNumberToObject(s, analogico ? "mv" : "v", v);
      return nullptr;
    }
    if (!strcmp(o, "programas")) {
      if (const char* error = programas_.disponible()) return error;
      cJSON_AddItemToObject(s, "programas", programas_.lista());
      cJSON_AddBoolToObject(s, "seguro", programas_.seguro());
      return nullptr;
    }
    if (!strcmp(o, "guardar")) {
      uint64_t pines = 0;
      const cJSON* pin;
      cJSON_ArrayForEach(pin, cJSON_GetObjectItemCaseSensitive(e, "pines")) {
        if (!cJSON_IsNumber(pin) || pin->valueint < 0 || pin->valueint > 63) return "Lista de pines no válida";
        pines |= 1ull << pin->valueint;
      }
      return programas_.guardar(n, texto(e, "d"), numero(e, "auto", 0) != 0, pines, natural(e, "seg", 0), texto(e, "c"));
    }
    if (!strcmp(o, "correr")) return programas_.correr(n, cJSON_Duplicate(cJSON_GetObjectItemCaseSensitive(e, "dato"), true));
    if (!strcmp(o, "parar")) {
      if (n) return programas_.parar(n);
      programas_.pararTodo();
      return nullptr;
    }
    if (!strcmp(o, "borrar")) return programas_.borrar(n);
    if (!strcmp(o, "auto")) return programas_.cambiarAuto(n, numero(e, "v", 0) != 0);
    if (!strcmp(o, "ver")) {
      char* codigo = programas_.leer(n);
      if (!codigo) return "No hay ningún programa con ese nombre";
      cJSON_AddStringToObject(s, "c", codigo);
      free(codigo);
      return nullptr;
    }
    if (!strcmp(o, "salida")) {
      cJSON* salida = programas_.salida(n);
      if (!salida) return "No hay ningún programa con ese nombre";
      cJSON_AddItemToObject(s, "salida", salida);
      return nullptr;
    }
    if (!strcmp(o, "suceso")) {
      if (!n || !*n || strlen(n) > 24) return "Nombre de suceso no válido";
      cJSON_AddNumberToObject(s, "llegados", programas_.suceso(n, cJSON_GetObjectItemCaseSensitive(e, "dato")));
      return nullptr;
    }
    if (!strcmp(o, "avisos")) { cJSON_AddItemToObject(s, "avisos", programas_.avisos()); return nullptr; }
    return "La placa no conoce esa orden: puede que su firmware sea anterior";
  }

  void estado(cJSON* s) {
    cJSON_AddNumberToObject(s, "version", 1);
    cJSON_AddStringToObject(s, "placa", ESP.getChipModel());
    cJSON* libres = cJSON_AddArrayToObject(s, "permitidos");
    cJSON* analogicos = cJSON_AddArrayToObject(s, "analogicos");
    for (int p = 0; p < 49; ++p) {
      if (Pines::permitido(p)) cJSON_AddItemToArray(libres, cJSON_CreateNumber(p));
      if (Pines::analogico(p)) cJSON_AddItemToArray(analogicos, cJSON_CreateNumber(p));
    }
    cJSON_AddItemToObject(s, "pines", pines_.informe());
    cJSON_AddNumberToObject(s, "segundos", millis() / 1000);
    cJSON_AddNumberToObject(s, "memoria", ESP.getFreeHeap());
    cJSON_AddNumberToObject(s, "minima", ESP.getMinFreeHeap());
    cJSON_AddNumberToObject(s, "psram", ESP.getFreePsram());
    cJSON_AddNumberToObject(s, "reinicio", int(esp_reset_reason()));
    cJSON_AddBoolToObject(s, "seguro", programas_.seguro());
    if (const char* e = programas_.disponible()) cJSON_AddStringToObject(s, "aviso", e);
  }

  Pines& pines_;
  Programas& programas_;
};
