// A pointer on a desktop nobody sees. Reads `move X Y`, `down`, `up`, `right down`, `right up`, `wheel N` from its input.
#include <linux/input-event-codes.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <wayland-client.h>
#include "virtual-pointer.h"

static struct zwlr_virtual_pointer_manager_v1 *manager;
static struct wl_seat *seat;

static void found(void *data, struct wl_registry *registry, uint32_t name, const char *kind, uint32_t version) {
  if (!strcmp(kind, "zwlr_virtual_pointer_manager_v1")) manager = wl_registry_bind(registry, name, &zwlr_virtual_pointer_manager_v1_interface, 1);
  if (!strcmp(kind, "wl_seat")) seat = wl_registry_bind(registry, name, &wl_seat_interface, 1);
}
static void gone(void *data, struct wl_registry *registry, uint32_t name) {}
static const struct wl_registry_listener listener = {found, gone};

static uint32_t now(void) {
  struct timespec t;
  clock_gettime(CLOCK_MONOTONIC, &t);
  return t.tv_sec * 1000 + t.tv_nsec / 1000000;
}

int main(int count, char **args) {
  int width = atoi(args[1]), height = atoi(args[2]);
  struct wl_display *display = wl_display_connect(NULL);
  if (!display) return 1;
  wl_registry_add_listener(wl_display_get_registry(display), &listener, NULL);
  wl_display_roundtrip(display);
  if (!manager) return 2;
  struct zwlr_virtual_pointer_v1 *hand = zwlr_virtual_pointer_manager_v1_create_virtual_pointer(manager, seat);
  char line[200];
  while (fgets(line, sizeof line, stdin)) {
    int a, b;
    if (sscanf(line, "move %d %d", &a, &b) == 2) zwlr_virtual_pointer_v1_motion_absolute(hand, now(), a, b, width, height);
    else if (!strncmp(line, "down", 4)) zwlr_virtual_pointer_v1_button(hand, now(), BTN_LEFT, 1);
    else if (!strncmp(line, "up", 2)) zwlr_virtual_pointer_v1_button(hand, now(), BTN_LEFT, 0);
    else if (!strncmp(line, "right down", 10)) zwlr_virtual_pointer_v1_button(hand, now(), BTN_RIGHT, 1);
    else if (!strncmp(line, "right up", 8)) zwlr_virtual_pointer_v1_button(hand, now(), BTN_RIGHT, 0);
    else if (sscanf(line, "wheel %d", &a) == 1) {
      zwlr_virtual_pointer_v1_axis_source(hand, 0);
      zwlr_virtual_pointer_v1_axis_discrete(hand, now(), 0, wl_fixed_from_int(a * 15), a);
    }
    zwlr_virtual_pointer_v1_frame(hand);
    wl_display_roundtrip(display);
  }
  return 0;
}
