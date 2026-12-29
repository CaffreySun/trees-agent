// Only the author of this plugin knows how to arrange its columns.
export default function mount(element, initial) {
  const board = document.createElement('div')
  board.className = 'todo-columns'
  element.append(board)
  function update({ data, action, readOnly }) {
    board.replaceChildren()
    for (const done of [false, true]) {
      const column = document.createElement('section')
      const title = document.createElement('strong')
      title.textContent = done ? '已完成' : '待处理'
      column.append(title)
      if (done && !readOnly) {
        column.ondragover = (event) => event.preventDefault()
        column.ondrop = (event) => {
          event.preventDefault()
          const id = event.dataTransfer.getData('application/x-trees-todo')
          if (data.some((r) => String(r.id) === id && !r.done)) action('complete-' + id)
        }
      }
      for (const row of data.filter((item) => item.done === done)) {
        const task = document.createElement('div')
        task.textContent = row.id + ' · ' + row.text
        if (!done && !readOnly) {
          task.draggable = true
          task.ondragstart = (event) =>
            event.dataTransfer.setData('application/x-trees-todo', String(row.id))
          const button = document.createElement('button')
          button.type = 'button'
          button.textContent = '完成'
          button.onclick = () => action('complete-' + row.id)
          task.append(button)
        }
        column.append(task)
      }
      board.append(column)
    }
  }
  update(initial)
  return { update, dispose: () => board.remove() }
}
