# make            the solver
# make toys       validation on games with known answers
CXX ?= clang++
CXXFLAGS = -O3 -std=c++17 -march=native -ffast-math -Wall -Wno-unused-parameter
OUT ?= build
all: $(OUT)/preflop $(OUT)/toys
$(OUT)/%: %.cpp cards.h abstraction.h tree.h mccfr.h pause.h
	mkdir -p $(OUT) && $(CXX) $(CXXFLAGS) $< -o $@ -lpthread
toys: $(OUT)/toys
	$(OUT)/toys
