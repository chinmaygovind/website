CXX = clang++
FLAGS = -std=c++20 -O3 -ffast-math -mrecip=all -march=native -Wall -Wno-psabi -Wno-vla-cxx-extension -pthread
gtosolve: src/*.cc src/*.h
	$(CXX) $(FLAGS) $(EXTRA) -o $@ src/main.cc
clean:
	rm -f gtosolve
