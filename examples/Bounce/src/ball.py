# ball.py - a ball that bounces off the screen edges.
from hpprime import fillrect

W, H = 320, 240


class Ball:
    def __init__(self, x, y, dx, dy, size, color):
        self.x, self.y = x, y
        self.dx, self.dy = dx, dy
        self.size = size
        self.color = color

    def step(self):
        self.x += self.dx
        self.y += self.dy
        if self.x < 0 or self.x + self.size > W:
            self.dx = -self.dx
            self.x += 2 * self.dx
        if self.y < 0 or self.y + self.size > H:
            self.dy = -self.dy
            self.y += 2 * self.dy

    def draw(self, g):
        fillrect(g, self.x, self.y, self.size, self.size, self.color, self.color)
