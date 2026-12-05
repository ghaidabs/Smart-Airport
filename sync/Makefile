CC ?= cc
CFLAGS ?= -std=c11 -O2 -Wall -Wextra -Wpedantic
LDLIBS ?= -pthread

.PHONY: all run clean

all: race_demo

race_demo: race_demo.c
	$(CC) $(CFLAGS) -o $@ $< $(LDLIBS)

run: race_demo
	./race_demo

clean:
	rm -f race_demo
