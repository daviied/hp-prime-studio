# Bounce - draws off-screen in G1 and copies it to the screen each frame.
from hpprime import *
from ball import Ball

BG = 0x101830
KEY_ESC = 4
FRAMES = 500            # about 10 seconds; also keeps runs on a PC short

balls = [
    Ball(20, 30, 4, 3, 12, 0xFF5050),
    Ball(150, 100, -3, 5, 16, 0x50FF80),
    Ball(250, 60, 5, -4, 10, 0x50A0FF),
]

dimgrob(1, 320, 240, BG)
for frame in range(FRAMES):
    if keyboard() & (1 << KEY_ESC):
        break
    fillrect(1, 0, 0, 320, 240, BG, BG)
    for b in balls:
        b.step()
        b.draw(1)
    textout(1, 4, 4, "Bounce  " + str(frame), 0xFFFFFF)
    blit(0, 0, 0, 1)
    eval("WAIT(0.02)")
