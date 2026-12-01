"""Probe the focused X11 widget with the system AT-SPI bindings. Never read field contents."""
from collections import deque
from time import monotonic

import gi
gi.require_version("Atspi", "2.0")
from gi.repository import Atspi


def children(node):
    for i in range(node.get_child_count()):
        child = node.get_child_at_index(i)
        if child is not None:
            yield child


def focused_editor():
    deadline = monotonic() + 0.65
    desktop = Atspi.get_desktop(0)
    pending = deque()
    for app in children(desktop):
        for window in children(app):
            if window.get_state_set().contains(Atspi.StateType.ACTIVE):
                pending.append(window)
    while pending and monotonic() < deadline:
        node = pending.popleft()
        states = node.get_state_set()
        if states.contains(Atspi.StateType.FOCUSED):
            return states.contains(Atspi.StateType.EDITABLE) or node.get_role() == Atspi.Role.TERMINAL
        if states.contains(Atspi.StateType.SHOWING):
            pending.extend(children(node))
    return False


if __name__ == "__main__":
    raise SystemExit(0 if focused_editor() else 1)
