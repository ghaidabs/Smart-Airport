/* Check-then-act race using atomics (no C data race / undefined behavior). */
#define _XOPEN_SOURCE 700

#include <pthread.h>
#include <stdatomic.h>
#include <stdio.h>
#include <stdlib.h>

typedef struct {
    pthread_barrier_t *start;
    pthread_barrier_t *checked;
    pthread_mutex_t *lock;
    atomic_int *remaining;
    atomic_int *claims;
    int protected;
} contender_args;

static void *contend(void *opaque) {
    contender_args *args = opaque;
    pthread_barrier_wait(args->start);

    if (args->protected) {
        pthread_mutex_lock(args->lock);
        if (atomic_load(args->remaining) > 0) {
            atomic_fetch_sub(args->remaining, 1);
            atomic_fetch_add(args->claims, 1);
        }
        pthread_mutex_unlock(args->lock);
        return NULL;
    }

    int saw_ticket = atomic_load(args->remaining) > 0;
    pthread_barrier_wait(args->checked); /* both read before either update */
    if (saw_ticket) {
        atomic_fetch_sub(args->remaining, 1);
        atomic_fetch_add(args->claims, 1);
    }
    return NULL;
}

static int run_demo(int protected) {
    pthread_t threads[2];
    atomic_int remaining = 1;
    atomic_int claims = 0;
    pthread_barrier_t start;
    pthread_barrier_t checked;
    pthread_mutex_t lock = PTHREAD_MUTEX_INITIALIZER;
    pthread_barrier_init(&start, NULL, 3); /* two workers plus main */
    pthread_barrier_init(&checked, NULL, 2);
    contender_args args = {&start, &checked, &lock, &remaining, &claims, protected};

    for (int i = 0; i < 2; ++i) {
        int error = pthread_create(&threads[i], NULL, contend, &args);
        if (error != 0) {
            fprintf(stderr, "pthread_create failed: %d\n", error);
            exit(EXIT_FAILURE);
        }
    }
    pthread_barrier_wait(&start);
    for (int i = 0; i < 2; ++i) {
        pthread_join(threads[i], NULL);
    }

    printf("%s: %d reservation(s), %d ticket(s) remaining\n",
           protected ? "With lock" : "Without lock",
           atomic_load(&claims), atomic_load(&remaining));
    pthread_mutex_destroy(&lock);
    pthread_barrier_destroy(&checked);
    pthread_barrier_destroy(&start);
    return atomic_load(&claims);
}

int main(void) {
    int unsafe_claims = run_demo(0);
    int safe_claims = run_demo(1);
    return unsafe_claims == 2 && safe_claims == 1 ? EXIT_SUCCESS : EXIT_FAILURE;
}
