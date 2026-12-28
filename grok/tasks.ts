/**
 * What people ask a small program to do, in their words and not ours. A task says what goes in and
 * what comes out, and never how: naming a method or a loop would answer the question being asked.
 */
export interface Task {
  id: string
  /** what the reader is told, after the function's name and parameters */
  ask: string
  /** each parameter in order: its name, and what it is in plain words */
  params: Array<[name: string, what: string]>
  args: unknown[]
  want: Record<string, unknown>
}

const ORDERS = [
  { id: 'a', customer: 'Ann', price: 20, qty: 2, paid: true },
  { id: 'b', customer: 'Bo', price: 5.5, qty: 1, paid: false },
  { id: 'c', customer: 'Ann', price: 3, qty: 4, paid: true },
]
const orders: [string, string] = [
  'orders',
  'a list of orders, each with id (text), customer (text), price (number), qty (number) and paid (true or false)',
]

export const TASKS: Task[] = [
  {
    id: 'total',
    params: [orders, ['taxRate', 'a number such as 0.255']],
    ask: 'Work out the net total of the orders (price times qty), and the tax on it. Return an object with net and tax.',
    args: [ORDERS, 0.5],
    want: { net: 57.5, tax: 28.75 },
  },
  {
    id: 'unpaid',
    params: [orders],
    ask: 'Return an object with ids, the ids of the orders that are not paid, and count, how many there are.',
    args: [ORDERS],
    want: { ids: ['b'], count: 1 },
  },
  {
    id: 'by-customer',
    params: [orders],
    ask: 'Return an object with totals, which maps each customer to the sum of price times qty over their orders.',
    args: [ORDERS],
    want: { totals: { Ann: 52, Bo: 5.5 } },
  },
  {
    id: 'top',
    params: [orders, ['limit', 'a whole number']],
    ask: 'Return an object with ids, the ids of the orders with the highest price, highest first, at most limit of them.',
    args: [ORDERS, 2],
    want: { ids: ['a', 'b'] },
  },
  {
    id: 'numbered',
    params: [['names', 'a list of text']],
    ask: 'Return an object with lines, where each name is numbered from 1, like "1. Ann".',
    args: [['Ann', 'Bo']],
    want: { lines: ['1. Ann', '2. Bo'] },
  },
  {
    id: 'slug',
    params: [['title', 'text']],
    ask: 'Return an object with slug: the title in lower case, with every run of characters that are not letters or digits turned into one hyphen, and no hyphen at either end.',
    args: ['Hello,  World 2!'],
    want: { slug: 'hello-world-2' },
  },
  {
    id: 'word-count',
    params: [['text', 'text, words separated by single spaces']],
    ask: 'Return an object with counts, which maps each word in lower case to how often it occurs.',
    args: ['The cat the dog'],
    want: { counts: { the: 2, cat: 1, dog: 1 } },
  },
  {
    id: 'grade',
    params: [['score', 'a number from 0 to 100']],
    ask: 'Return an object with grade: "A" from 90, "B" from 80, "C" from 70, otherwise "F".',
    args: [83],
    want: { grade: 'B' },
  },
  {
    id: 'shipping',
    params: [
      ['method', 'one of "post", "courier" or "pickup"'],
      ['weight', 'a number of kilograms'],
    ],
    ask: 'Return an object with cost. Post costs 5 plus 1 per kilogram, courier costs 12 plus 2 per kilogram, and pickup is free.',
    args: ['courier', 3],
    want: { cost: 18 },
  },
  {
    id: 'validate',
    params: [
      [
        'user',
        'an object with name (text), age (number) and email (text, may be missing)',
      ],
    ],
    ask: 'Return an object with errors, a list that holds "name" if the name is empty, "age" if the age is below 18, and "email" if the email is missing or has no @ in it, in that order.',
    args: [{ name: '', age: 20 }],
    want: { errors: ['name', 'email'] },
  },
  {
    id: 'has-any',
    params: [orders, ['customer', 'text']],
    ask: 'Return an object with any, true if that customer has at least one order, and allPaid, true if every order of that customer is paid.',
    args: [ORDERS, 'Ann'],
    want: { any: true, allPaid: true },
  },
  {
    id: 'stats',
    params: [['values', 'a list of numbers, never empty']],
    ask: 'Return an object with min, max and mean.',
    args: [[4, 1, 7]],
    want: { min: 1, max: 7, mean: 4 },
  },
  {
    id: 'unique',
    params: [['tags', 'a list of text']],
    ask: 'Return an object with tags: the same tags without repeats, sorted alphabetically.',
    args: [['b', 'a', 'b']],
    want: { tags: ['a', 'b'] },
  },
  {
    id: 'first-gap',
    params: [['ids', 'a list of whole numbers in rising order, starting at 1']],
    ask: 'Return an object with missing: the first whole number that is not in the list, counting from 1.',
    args: [[1, 2, 4, 5]],
    want: { missing: 3 },
  },
  {
    id: 'update',
    params: [orders, ['id', 'text'], ['discount', 'a number such as 0.1']],
    ask: 'Return an object with orders: the same list, except that the order with that id has its price reduced by the discount and is marked as paid.',
    args: [ORDERS.slice(0, 2), 'b', 0.5],
    want: {
      orders: [ORDERS[0], { ...ORDERS[1], price: 2.75, paid: true }],
    },
  },
  {
    id: 'query',
    params: [['query', 'text such as "a=1&b=2"']],
    ask: 'Return an object with values, which maps each name to its value as text.',
    args: ['a=1&b=2'],
    want: { values: { a: '1', b: '2' } },
  },
]
